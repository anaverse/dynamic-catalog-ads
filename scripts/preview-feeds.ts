// Build both feeds from sample/manifest.json, with no Shopify, Placid or database.
// Run: npm run preview-feeds   (writes sample/meta-catalog.csv and sample/google-merchant.tsv)
import { readFileSync, writeFileSync } from "node:fs";
import { GOOGLE_COLUMNS, META_COLUMNS, googleRow, metaRow, toCsv, toTsv, type FeedSettings } from "../lib/feeds.ts";
import type { RenderedAd } from "../lib/types.ts";

const settings: FeedSettings = {
  storeUrl: "https://example-store.com",
  brand: "Example Store",
  country: "US",
  googleProductCategory: "Home & Garden > Lighting", // fallback for products without a category
};
const rows: RenderedAd[] = JSON.parse(readFileSync("sample/manifest.json", "utf8"));

writeFileSync("sample/meta-catalog.csv", toCsv(META_COLUMNS, rows.map((r) => metaRow(r, settings))));
writeFileSync("sample/google-merchant.tsv", toTsv(GOOGLE_COLUMNS, rows.map((r) => googleRow(r, settings))));
console.log(`wrote ${rows.length} rows to sample/meta-catalog.csv and sample/google-merchant.tsv`);
