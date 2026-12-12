import type { RenderedAd, VariantForRender } from "./types";

// Decide what to do with one variant before spending a render. Pure, so every rule
// below has a test.
export type Plan =
  | { action: "skip"; reason: "missing" }                                  // gone, and nothing stored
  | { action: "archive"; reason: "missing" | "not-active" | "out-of-stock" }
  | { action: "refresh" }    // creative still valid; feed-only fields (stock, handle, SKU…) moved
  | { action: "noop" }
  | { action: "render" };

export type FeedFields = Pick<
  RenderedAd,
  | "product_id" | "sku" | "barcode" | "handle" | "title" | "variant_title" | "google_product_category"
  | "description" | "price_cents" | "compare_at_cents" | "currency" | "inventory_qty" | "source_image_url"
>;

// Everything the feeds read from Shopify. Kept separate from the creative so a handle,
// SKU or description edit reaches the feeds without paying for a render.
export function feedFields(v: VariantForRender): FeedFields {
  return {
    product_id: v.productId,
    sku: v.sku,
    barcode: v.barcode,
    handle: v.handle,
    title: v.title,
    variant_title: v.variantTitle,
    google_product_category: v.category,
    description: v.description,
    price_cents: v.priceCents,
    compare_at_cents: v.compareAtCents,
    currency: v.currency,
    inventory_qty: v.inventoryQty,
    source_image_url: v.imageUrl,
  };
}

export function feedFieldsChanged(existing: RenderedAd, v: VariantForRender): boolean {
  const next = feedFields(v);
  return (Object.keys(next) as (keyof FeedFields)[]).some((k) => existing[k] !== next[k]);
}

export function planRender(
  variant: VariantForRender | null,
  existing: RenderedAd | null,
  inputHash: string | null,
  force = false,
): Plan {
  const listed = existing !== null && existing.status !== "archived";
  // A deleted variant (or one that lost its photo) must leave the feeds, not linger on its old row.
  if (!variant) return listed ? { action: "archive", reason: "missing" } : { action: "skip", reason: "missing" };
  // Draft/archived products and sold-out variants leave the feed: an ad for something
  // you can't buy wastes spend.
  if (variant.productStatus !== "ACTIVE") return { action: "archive", reason: "not-active" };
  if (variant.inventoryQty <= 0) return { action: "archive", reason: "out-of-stock" };

  const complete = Boolean(existing?.cloudinary_url && existing.cloudinary_url_1x1 && existing.cloudinary_url_9x16);
  // needs_retry keeps a failed attempt's intent (including a forced template refresh, whose hash
  // doesn't change) alive until a render actually publishes.
  const unchanged = !force && existing?.status === "active" && !existing.needs_retry
    && existing.render_input_hash === inputHash && complete;
  if (!unchanged) return { action: "render" };
  return feedFieldsChanged(existing!, variant) ? { action: "refresh" } : { action: "noop" };
}

// What Shopify currently says about a product, for reconciling the manifest.
export type VariantState = { stock: number; hasImage: boolean };
export type ProductState = { status: string; variants: Map<number, VariantState> };

// Variants allowed in the feeds: the product is active, and the variant is in stock and has a
// photo (its own or the product's). The same rule as planRender, applied to a whole product.
export function eligibleVariants(p: ProductState): number[] {
  if (p.status !== "ACTIVE") return [];
  return [...p.variants].filter(([, v]) => v.stock > 0 && v.hasImage).map(([id]) => id);
}

// Hourly reconcile of rows already in the feeds against Shopify, independent of recent edits,
// so a lost delete webhook, a removed photo or a stock change that never touched the product
// still lands.
//  archive: product gone or not active, variant gone, sold out or without a photo
//  recheck: still eligible but stock moved; run the normal plan for it
export function reconcileRows(
  rows: Pick<RenderedAd, "variant_id" | "product_id" | "inventory_qty">[],
  products: Map<number, ProductState>,
): { archive: number[]; recheck: number[] } {
  const archive: number[] = [];
  const recheck: number[] = [];
  for (const r of rows) {
    const p = products.get(r.product_id);
    const ok = p ? eligibleVariants(p).includes(r.variant_id) : false;
    if (!ok) archive.push(r.variant_id);
    else if (p!.variants.get(r.variant_id)!.stock !== r.inventory_qty) recheck.push(r.variant_id);
  }
  return { archive, recheck };
}

// A failed re-render keeps the last good generation in both feeds (with current feed fields,
// so the listed price matches the store) and flags the row for retry. Only a variant that has
// never rendered successfully is stored as failed, which keeps it out of the feeds.
export function failureRow(
  current: RenderedAd | null, fields: FeedFields, hash: string, msg: string, variantId: number,
): Omit<RenderedAd, "rendered_at"> {
  const retry = { last_error: msg, needs_retry: true, retry_attempts: (current?.retry_attempts ?? 0) + 1 };
  const live = current?.status === "active" && current.cloudinary_url && current.cloudinary_url_1x1 && current.cloudinary_url_9x16;
  if (live) {
    // Keep the old creatives and their hash: the next attempt sees needs_retry and renders again.
    const { rendered_at: _, ...keep } = current;
    return { ...keep, ...fields, ...retry };
  }
  return {
    variant_id: variantId, ...fields, render_input_hash: hash,
    cloudinary_url: current?.cloudinary_url ?? "", cloudinary_url_1x1: current?.cloudinary_url_1x1 ?? null,
    cloudinary_url_9x16: current?.cloudinary_url_9x16 ?? null, status: "failed", ...retry,
  };
}
