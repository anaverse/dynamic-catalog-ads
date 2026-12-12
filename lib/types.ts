// Shared shapes. Kept free of runtime imports so the pure modules (plan, feeds,
// templates) can be unit-tested with plain `node --test`.

export type VariantForRender = {
  variantId: number;
  productId: number;
  sku: string | null;
  barcode: string | null;  // GTIN/UPC/EAN when the store has one
  handle: string;
  title: string;           // product title
  variantTitle: string;    // option label, e.g. "Large / Blue"; "Default Title" when there are no options
  description: string | null;
  priceCents: number;
  compareAtCents: number | null;
  currency: string;
  inventoryQty: number;
  imageUrl: string;
  category: string | null; // Shopify standard product category (based on Google's taxonomy); check Merchant Center diagnostics for any it rejects
  tags: string[];
  productStatus: string;   // ACTIVE | DRAFT | ARCHIVED
};

// active: in both feeds. archived: sold out, draft or deleted. failed: never rendered successfully
// (a failed *re*-render keeps the row active on its last good creatives and sets needs_retry).
export type ManifestStatus = "active" | "archived" | "failed";

// One row per variant: the source of truth for both feeds.
export type RenderedAd = {
  variant_id: number;
  product_id: number;
  sku: string | null;
  barcode: string | null;
  handle: string;
  title: string;
  variant_title: string;
  google_product_category: string | null;
  description: string | null;
  price_cents: number;
  compare_at_cents: number | null;
  currency: string;
  inventory_qty: number;
  source_image_url: string;          // clean product photo: Google's image_link
  render_input_hash: string;
  cloudinary_url: string;            // 4:5 creative: Meta's image_link
  cloudinary_url_1x1: string | null; // Meta additional_image_link
  cloudinary_url_9x16: string | null;// Meta additional_image_link
  rendered_at: string;
  status: ManifestStatus;
  last_error: string | null;
  needs_retry: boolean;              // last render attempt failed; the cron retries it
  retry_attempts: number;
};

// One request in the render queue: the revision is issued by Postgres on every (re)queue.
export type QueueItem = { variant_id: number; force: boolean; revision: number };
