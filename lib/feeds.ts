import type { RenderedAd } from "./types";

// Two feeds from one manifest:
//  - Meta gets the designed creative: branded templates are what make catalog ads stand out.
//  - Google gets the clean product photo: Shopping policy rejects images with promotional
//    overlays (price badges, logos, text), so the creative must never reach image_link there.

export type FeedSettings = {
  storeUrl: string;
  brand: string;
  country: string;
  googleProductCategory: string; // fallback when a product has no Shopify category
};

export function productUrl(r: RenderedAd, s: FeedSettings): string {
  return `${s.storeUrl.replace(/\/$/, "")}/products/${r.handle}?variant=${r.variant_id}`;
}

export function fullTitle(r: RenderedAd): string {
  return r.variant_title && r.variant_title !== "Default Title" ? `${r.title} - ${r.variant_title}` : r.title;
}

// Both platforms want the regular price in `price` and the discounted price in
// `sale_price`. Putting the current price in both hides the discount from shoppers.
export function prices(r: RenderedAd): { price: string; sale_price: string } {
  const fmt = (c: number) => `${(c / 100).toFixed(2)} ${r.currency}`;
  const onSale = r.compare_at_cents !== null && r.compare_at_cents > r.price_cents;
  return onSale
    ? { price: fmt(r.compare_at_cents!), sale_price: fmt(r.price_cents) }
    : { price: fmt(r.price_cents), sale_price: "" };
}

export function stripHtml(html: string, max = 5000): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;:!?])/g, "$1") // "sleeve</strong>." must not become "sleeve ."
    .trim()
    .slice(0, max);
}

// Same id format as Shopify's own Google channel, so Merchant Center history and any
// supplemental feeds keep matching if the store ever switches between the two.
export function googleOfferId(r: RenderedAd, country: string): string {
  return `shopify_${country}_${r.product_id}_${r.variant_id}`;
}

export const META_COLUMNS = [
  "id", "title", "description", "availability", "condition", "price", "sale_price", "link",
  "image_link", "additional_image_link", "brand", "item_group_id", "google_product_category",
] as const;

export function metaRow(r: RenderedAd, s: FeedSettings): Record<(typeof META_COLUMNS)[number], string> {
  return {
    id: String(r.variant_id),
    title: fullTitle(r).slice(0, 200),
    description: stripHtml(r.description ?? "") || fullTitle(r),
    availability: r.inventory_qty > 0 ? "in stock" : "out of stock",
    condition: "new",
    ...prices(r),
    link: productUrl(r, s),
    image_link: r.cloudinary_url,
    additional_image_link: [r.cloudinary_url_1x1, r.cloudinary_url_9x16].filter(Boolean).join(","),
    brand: s.brand,
    item_group_id: String(r.product_id),
    google_product_category: r.google_product_category || s.googleProductCategory,
  };
}

export const GOOGLE_COLUMNS = [
  "id", "title", "description", "link", "image_link", "availability", "price", "sale_price",
  "brand", "gtin", "mpn", "identifier_exists", "condition", "item_group_id", "google_product_category",
] as const;

// A barcode is a GTIN only if it is 8, 12, 13 or 14 digits (spaces and hyphens allowed as
// separators) and its GS1 check digit is right. Anything else would get the offer disapproved.
export function validGtin(barcode: string | null): string {
  const raw = (barcode ?? "").trim();
  if (!/^[0-9][0-9 -]*$/.test(raw)) return "";
  const digits = raw.replace(/[ -]/g, "");
  if (![8, 12, 13, 14].includes(digits.length)) return "";
  const body = [...digits.slice(0, -1)].map(Number).reverse();
  // From the right, weights alternate 3, 1, 3, …
  const sum = body.reduce((acc, n, i) => acc + n * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === Number(digits.at(-1)) ? digits : "";
}

export function googleRow(r: RenderedAd, s: FeedSettings): Record<(typeof GOOGLE_COLUMNS)[number], string> {
  const gtin = validGtin(r.barcode);
  return {
    id: googleOfferId(r, s.country),
    title: fullTitle(r).slice(0, 150),
    description: stripHtml(r.description ?? "") || fullTitle(r),
    link: productUrl(r, s),
    image_link: r.source_image_url,
    availability: r.inventory_qty > 0 ? "in_stock" : "out_of_stock",
    ...prices(r),
    brand: s.brand,
    gtin,
    mpn: gtin ? "" : (r.sku ?? ""),
    // Without a GTIN or an MPN, Google wants an explicit "no" instead of a missing value.
    identifier_exists: gtin || r.sku ? "yes" : "no",
    condition: "new",
    item_group_id: String(r.product_id),
    google_product_category: r.google_product_category || s.googleProductCategory,
  };
}

// RFC 4180: quote fields containing a comma, quote or newline; double inner quotes.
export function toCsv(columns: readonly string[], rows: Record<string, string>[]): string {
  const esc = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return [columns.join(","), ...rows.map((r) => columns.map((c) => esc(r[c] ?? "")).join(","))].join("\r\n") + "\r\n";
}

// Merchant Center TSV: tabs and newlines inside values are not allowed, so flatten them.
export function toTsv(columns: readonly string[], rows: Record<string, string>[]): string {
  const esc = (v: string) => v.replace(/[\t\r\n]+/g, " ");
  return [columns.join("\t"), ...rows.map((r) => columns.map((c) => esc(r[c] ?? "")).join("\t"))].join("\n") + "\n";
}
