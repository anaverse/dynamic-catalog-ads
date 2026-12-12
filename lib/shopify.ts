import { env } from "./env";
import type { VariantForRender } from "./types";
import type { ProductState } from "./plan";

export type { VariantForRender };

// Shopify Admin GraphQL — stable API version, revisit quarterly per Shopify deprecation cycle.
const API_VERSION = "2025-01";
const endpoint = () =>
  `https://${env.SHOPIFY_STORE}/admin/api/${API_VERSION}/graphql.json`;

export async function shopifyGraphQL<T>(query: string, variables?: Record<string, unknown>): Promise<T> {
  const res = await fetch(endpoint(), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Shopify-Access-Token": env.SHOPIFY_ADMIN_TOKEN,
    },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) throw new Error(`Shopify ${res.status}: ${await res.text()}`);
  const json = (await res.json()) as { data?: T; errors?: unknown };
  if (json.errors) throw new Error(`Shopify GraphQL: ${JSON.stringify(json.errors)}`);
  return json.data as T;
}

// Fetch everything the renderer needs in one round trip, keyed by variant.
export async function fetchVariant(variantGid: string): Promise<VariantForRender | null> {
  const data = await shopifyGraphQL<{
    productVariant: {
      id: string;
      sku: string | null;
      barcode: string | null;
      title: string;
      price: string;
      compareAtPrice: string | null;
      inventoryQuantity: number;
      image: { url: string } | null;
      product: {
        id: string;
        title: string;
        handle: string;
        status: string;
        description: string | null;
        tags: string[];
        category: { fullName: string } | null;
        featuredImage: { url: string } | null;
      };
    } | null;
  }>(
    `query Variant($id: ID!) {
      productVariant(id: $id) {
        id sku barcode title price compareAtPrice inventoryQuantity
        image { url }
        product { id title handle status description tags category { fullName } featuredImage { url } }
      }
    }`,
    { id: variantGid },
  );

  const v = data.productVariant;
  if (!v) return null;

  const imageUrl = v.image?.url ?? v.product.featuredImage?.url;
  if (!imageUrl) return null; // no image = no ad

  return {
    variantId: Number(v.id.split("/").pop()),
    productId: Number(v.product.id.split("/").pop()),
    sku: v.sku,
    barcode: v.barcode,
    handle: v.product.handle,
    title: v.product.title,
    variantTitle: v.title, // option label, e.g. "Large / Blue"
    description: v.product.description,
    priceCents: Math.round(Number(v.price) * 100),
    compareAtCents: v.compareAtPrice ? Math.round(Number(v.compareAtPrice) * 100) : null,
    currency: env.CURRENCY,
    inventoryQty: v.inventoryQuantity,
    imageUrl,
    category: v.product.category?.fullName ?? null,
    tags: v.product.tags,
    productStatus: v.product.status, // "ACTIVE" | "DRAFT" | "ARCHIVED"
  };
}

// observedAt is when the read of this product began: Postgres orders observations by it, so a
// slow read that started before a delete can't overwrite the deletion (apply_product_state).
export type ProductVariants = ProductState & { productId: number; observedAt: Date };

type VariantNode = { id: string; inventoryQuantity: number; image: { url: string } | null };
type VariantConnection = { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: VariantNode[] };
type ProductNode = { id: string; status: string; featuredImage: { url: string } | null; variants: VariantConnection };
const VARIANT_FIELDS = `pageInfo { hasNextPage endCursor } nodes { id inventoryQuantity image { url } }`;
// Small nested pages: Shopify can refuse a large nested read even within its cost limit, and the
// remaining variants are paged lazily per product (allVariants).
const PRODUCT_FIELDS = `id status featuredImage { url } variants(first: 100) { ${VARIANT_FIELDS} }`;
const PRODUCTS_PER_PAGE = 10;

const numericId = (gid: string) => Number(gid.split("/").pop());

// A product's full variant list: the first 100 come with the product, the rest are paged here
// (Shopify allows up to 2,048 variants per product).
async function allVariants(p: ProductNode, observedAt: Date): Promise<ProductVariants> {
  const variants = new Map<number, { stock: number; hasImage: boolean }>();
  const productHasImage = Boolean(p.featuredImage?.url);
  let conn = p.variants;
  for (;;) {
    for (const v of conn.nodes) {
      variants.set(numericId(v.id), { stock: v.inventoryQuantity, hasImage: Boolean(v.image?.url) || productHasImage });
    }
    if (!conn.pageInfo.hasNextPage) break;
    const data: { product: { variants: VariantConnection } } = await shopifyGraphQL(
      `query MoreVariants($id: ID!, $cursor: String) {
        product(id: $id) { variants(first: 100, after: $cursor) { ${VARIANT_FIELDS} } }
      }`,
      { id: p.id, cursor: conn.pageInfo.endCursor },
    );
    conn = data.product.variants;
  }
  return { productId: numericId(p.id), status: p.status, variants, observedAt };
}

// One page of products matching a Shopify search query. Each product comes with its own cursor,
// and its full variant list is fetched only when the caller asks for it (`load`), so a caller can
// save progress after every product and stop between any two of them.
export type ProductRef = { cursor: string; load: () => Promise<ProductVariants> };
export async function productsPage(
  query: string, cursor: string | null,
): Promise<{ products: ProductRef[]; hasNextPage: boolean }> {
  const observedAt = new Date();
  const data: { products: { pageInfo: { hasNextPage: boolean }; edges: Array<{ cursor: string; node: ProductNode }> } } =
    await shopifyGraphQL(
      `query ByQuery($q: String!, $cursor: String) {
        products(first: ${PRODUCTS_PER_PAGE}, after: $cursor, query: $q, sortKey: ID) {
          pageInfo { hasNextPage }
          edges { cursor node { ${PRODUCT_FIELDS} } }
        }
      }`,
      { q: query, cursor },
    );
  return {
    products: data.products.edges.map((e) => ({ cursor: e.cursor, load: () => allVariants(e.node, observedAt) })),
    hasNextPage: data.products.pageInfo.hasNextPage,
  };
}

// Current state of specific products, for reconciling the manifest. Deleted products are
// simply absent from the returned map.
export async function fetchProductStates(productIds: number[]): Promise<Map<number, ProductVariants>> {
  const out = new Map<number, ProductVariants>();
  for (let i = 0; i < productIds.length; i += 50) {
    const ids = productIds.slice(i, i + 50).map((id) => `gid://shopify/Product/${id}`);
    const observedAt = new Date();
    const data: { nodes: Array<ProductNode | null> } = await shopifyGraphQL(
      `query States($ids: [ID!]!) { nodes(ids: $ids) { ... on Product { ${PRODUCT_FIELDS} } } }`,
      { ids },
    );
    for (const p of data.nodes) if (p?.id) out.set(numericId(p.id), await allVariants(p, observedAt));
  }
  return out;
}

// Register a webhook topic pointing at our callback URL. Idempotent — reads existing
// subscriptions first and only creates missing ones.
export async function ensureWebhookRegistered(
  topic: string,
  callbackUrl: string,
): Promise<{ id: string; created: boolean }> {
  type ListResp = {
    webhookSubscriptions: {
      nodes: Array<{
        id: string;
        topic: string;
        endpoint: { __typename: string; callbackUrl?: string };
      }>;
    };
  };
  const list = await shopifyGraphQL<ListResp>(
    `{ webhookSubscriptions(first: 100) { nodes { id topic endpoint { __typename ... on WebhookHttpEndpoint { callbackUrl } } } } }`,
  );
  const existing = list.webhookSubscriptions.nodes.find(
    (n) => n.topic === topic && n.endpoint.callbackUrl === callbackUrl,
  );
  if (existing) return { id: existing.id, created: false };

  type CreateResp = {
    webhookSubscriptionCreate: {
      webhookSubscription: { id: string } | null;
      userErrors: Array<{ field: string[] | null; message: string }>;
    };
  };
  const res = await shopifyGraphQL<CreateResp>(
    `mutation($topic: WebhookSubscriptionTopic!, $sub: WebhookSubscriptionInput!) {
      webhookSubscriptionCreate(topic: $topic, webhookSubscription: $sub) {
        webhookSubscription { id }
        userErrors { field message }
      }
    }`,
    { topic, sub: { callbackUrl, format: "JSON" } },
  );
  const errs = res.webhookSubscriptionCreate.userErrors;
  if (errs.length > 0) throw new Error(`webhookSubscriptionCreate: ${JSON.stringify(errs)}`);
  const sub = res.webhookSubscriptionCreate.webhookSubscription;
  if (!sub) throw new Error("webhookSubscriptionCreate returned null subscription");
  return { id: sub.id, created: true };
}

// HMAC verification for Shopify webhooks. Constant-time compare to prevent timing attacks.
export async function verifyWebhookHmac(rawBody: string, headerHmac: string): Promise<boolean> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(env.SHOPIFY_WEBHOOK_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody));
  const computed = Buffer.from(sig).toString("base64");
  if (computed.length !== headerHmac.length) return false;
  let diff = 0;
  for (let i = 0; i < computed.length; i++) diff |= computed.charCodeAt(i) ^ headerHmac.charCodeAt(i);
  return diff === 0;
}
