import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { GOOGLE_COLUMNS, META_COLUMNS, googleRow, metaRow, prices, stripHtml, toCsv, toTsv, validGtin } from "../lib/feeds.ts";
import { ad } from "./fixtures.ts";

const S = { storeUrl: "https://shop.test/", brand: "Brand", country: "US", googleProductCategory: "Fallback" };

test("a sale puts the regular price in price and the discount in sale_price", () => {
  assert.deepEqual(prices(ad({ price_cents: 1500, compare_at_cents: 2000 })), { price: "20.00 USD", sale_price: "15.00 USD" });
  assert.deepEqual(prices(ad({ price_cents: 1500, compare_at_cents: 1000 })), { price: "15.00 USD", sale_price: "" });
});

test("Meta gets the branded creatives, Google gets the clean photo", () => {
  const m = metaRow(ad(), S);
  assert.equal(m.image_link, "https://cdn/4x5.jpg");
  assert.equal(m.additional_image_link, "https://cdn/1x1.jpg,https://cdn/9x16.jpg");
  assert.equal(googleRow(ad(), S).image_link, "https://img/clean.jpg");
});

test("Google ids match Shopify's channel format and availability uses underscores", () => {
  const g = googleRow(ad({ inventory_qty: 0 }), S);
  assert.equal(g.id, "shopify_US_10_1");
  assert.equal(g.availability, "out_of_stock");
  assert.equal(g.link, "https://shop.test/products/thing?variant=1");
});

test("identifiers: valid GTIN wins, SKU becomes MPN, neither means identifier_exists=no", () => {
  assert.deepEqual(pick(googleRow(ad({ barcode: "0123-4567-8905" }), S)), ["012345678905", "", "yes"]);
  assert.deepEqual(pick(googleRow(ad({ barcode: "123" }), S)), ["", "SKU-1", "yes"]);
  assert.deepEqual(pick(googleRow(ad({ barcode: null, sku: null }), S)), ["", "", "no"]);
});
const pick = (g: Record<string, string>) => [g.gtin, g.mpn, g.identifier_exists];

test("a GTIN needs the right length, only digit separators and a valid check digit", () => {
  assert.equal(validGtin("012345678905"), "012345678905");      // UPC-A
  assert.equal(validGtin("4006381333931"), "4006381333931");    // EAN-13
  assert.equal(validGtin("96385074"), "96385074");              // EAN-8
  assert.equal(validGtin("012345678906"), "");                  // wrong check digit
  assert.equal(validGtin("ABC012345678905"), "");               // letters are not separators
  assert.equal(validGtin("01234567890"), "");                   // 11 digits
  assert.deepEqual(pick(googleRow(ad({ barcode: "012345678906" }), S)), ["", "SKU-1", "yes"]);
});

test("product category falls back to the store default", () => {
  assert.equal(googleRow(ad({ google_product_category: "Apparel" }), S).google_product_category, "Apparel");
  assert.equal(googleRow(ad(), S).google_product_category, "Fallback");
});

test("CSV quotes commas, quotes and newlines; TSV flattens tabs and newlines", () => {
  assert.equal(toCsv(["a", "b"], [{ a: 'say "hi", ok', b: "x\ny" }]), 'a,b\r\n"say ""hi"", ok","x\ny"\r\n');
  assert.equal(toTsv(["a"], [{ a: "x\ty\nz" }]), "a\nx y z\n");
});

test("HTML is stripped without leaving spaces before punctuation", () => {
  assert.equal(stripHtml("<p>A <strong>bag</strong>.</p>"), "A bag.");
});

test("sample feeds match the committed files", () => {
  const rows = JSON.parse(readFileSync("sample/manifest.json", "utf8"));
  const s = { storeUrl: "https://example-store.com", brand: "Example Store", country: "US", googleProductCategory: "Home & Garden > Lighting" };
  assert.equal(toCsv(META_COLUMNS, rows.map((r: never) => metaRow(r, s))), readFileSync("sample/meta-catalog.csv", "utf8"));
  assert.equal(toTsv(GOOGLE_COLUMNS, rows.map((r: never) => googleRow(r, s))), readFileSync("sample/google-merchant.tsv", "utf8"));
});
