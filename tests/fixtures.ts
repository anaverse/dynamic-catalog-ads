import type { RenderedAd, VariantForRender } from "../lib/types.ts";

export function variant(over: Partial<VariantForRender> = {}): VariantForRender {
  return {
    variantId: 1, productId: 10, sku: "SKU-1", barcode: null, handle: "thing", title: "Thing",
    variantTitle: "Large", description: null, priceCents: 2500, compareAtCents: null, currency: "USD",
    inventoryQty: 5, imageUrl: "https://img/1.jpg", category: null, tags: [], productStatus: "ACTIVE", ...over,
  };
}

export function ad(over: Partial<RenderedAd> = {}): RenderedAd {
  return {
    variant_id: 1, product_id: 10, sku: "SKU-1", barcode: null, handle: "thing", title: "Thing",
    variant_title: "Large", google_product_category: null, description: null, price_cents: 2500,
    compare_at_cents: null, currency: "USD", inventory_qty: 5, source_image_url: "https://img/clean.jpg",
    render_input_hash: "h", cloudinary_url: "https://cdn/4x5.jpg", cloudinary_url_1x1: "https://cdn/1x1.jpg",
    cloudinary_url_9x16: "https://cdn/9x16.jpg", rendered_at: "2026-01-01T00:00:00Z", status: "active",
    last_error: null, needs_retry: false, retry_attempts: 0, ...over,
  };
}
