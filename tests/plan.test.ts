import { test } from "node:test";
import assert from "node:assert/strict";
import { eligibleVariants, failureRow, feedFields, planRender, reconcileRows } from "../lib/plan.ts";
import { ad, variant } from "./fixtures.ts";

test("a missing variant or image archives its row, or is skipped when nothing is stored", () => {
  assert.deepEqual(planRender(null, null, null), { action: "skip", reason: "missing" });
  assert.deepEqual(planRender(null, ad(), null), { action: "archive", reason: "missing" });
  assert.deepEqual(planRender(null, ad({ status: "failed" }), null), { action: "archive", reason: "missing" });
  assert.deepEqual(planRender(null, ad({ status: "archived" }), null), { action: "skip", reason: "missing" });
});

test("draft products and sold-out variants leave the feed", () => {
  assert.equal(planRender(variant({ productStatus: "DRAFT" }), ad(), "h").action, "archive");
  assert.deepEqual(planRender(variant({ inventoryQty: 0 }), ad(), "h"), { action: "archive", reason: "out-of-stock" });
});

test("first sighting renders", () => {
  assert.equal(planRender(variant(), null, "h").action, "render");
});

test("nothing visible changed: no render", () => {
  assert.equal(planRender(variant({ title: "Thing", imageUrl: "https://img/clean.jpg" }), ad(), "h").action, "noop");
});

test("stock or a feed-only field changed: refresh the row, keep the creative", () => {
  const same = { imageUrl: "https://img/clean.jpg" };
  assert.equal(planRender(variant({ ...same, inventoryQty: 99 }), ad(), "h").action, "refresh");
  assert.equal(planRender(variant({ ...same, handle: "renamed" }), ad(), "h").action, "refresh");
  assert.equal(planRender(variant({ ...same, sku: "SKU-2" }), ad(), "h").action, "refresh");
  assert.equal(planRender(variant({ ...same, barcode: "012345678905" }), ad(), "h").action, "refresh");
  assert.equal(planRender(variant({ ...same, description: "new" }), ad(), "h").action, "refresh");
  assert.equal(planRender(variant({ ...same, category: "Apparel" }), ad(), "h").action, "refresh");
});

test("price or image change (new hash), a missing size, a failed row or force all re-render", () => {
  assert.equal(planRender(variant(), ad(), "new-hash").action, "render");
  assert.equal(planRender(variant(), ad({ cloudinary_url_9x16: null }), "h").action, "render");
  assert.equal(planRender(variant(), ad({ status: "failed" }), "h").action, "render");
  assert.equal(planRender(variant(), ad(), "h", true).action, "render");
});

test("a failed attempt (including a forced template refresh) keeps rendering until one publishes", () => {
  // Same hash and complete creatives, which would be a noop, but the last attempt failed.
  assert.equal(planRender(variant({ title: "Thing", imageUrl: "https://img/clean.jpg" }), ad({ needs_retry: true }), "h").action, "render");
});

const s = (stock: number, hasImage = true) => ({ stock, hasImage });

test("eligible variants: active product, in stock, with a photo", () => {
  const p = { status: "ACTIVE", variants: new Map([[1, s(5)], [2, s(0)], [3, s(5, false)]]) };
  assert.deepEqual(eligibleVariants(p), [1]);
  assert.deepEqual(eligibleVariants({ ...p, status: "DRAFT" }), []);
});

test("reconcile archives deleted, inactive, removed, sold-out and photo-less variants, and rechecks stock moves", () => {
  const rows = [
    { variant_id: 1, product_id: 10, inventory_qty: 5 },  // unchanged
    { variant_id: 2, product_id: 10, inventory_qty: 5 },  // stock moved
    { variant_id: 3, product_id: 10, inventory_qty: 5 },  // variant removed from the product
    { variant_id: 4, product_id: 10, inventory_qty: 5 },  // sold out
    { variant_id: 7, product_id: 10, inventory_qty: 5 },  // its last photo was removed, stock unchanged
    { variant_id: 5, product_id: 20, inventory_qty: 5 },  // product deleted
    { variant_id: 6, product_id: 30, inventory_qty: 5 },  // product moved to draft
  ];
  const products = new Map([
    [10, { status: "ACTIVE", variants: new Map([[1, s(5)], [2, s(7)], [4, s(0)], [7, s(5, false)]]) }],
    [30, { status: "DRAFT", variants: new Map([[6, s(5)]]) }],
  ]);
  assert.deepEqual(reconcileRows(rows, products), { archive: [3, 4, 7, 5, 6], recheck: [2] });
});

test("a failed re-render keeps the live creatives and flags a retry; a failed first render stays out of the feeds", () => {
  const fields = feedFields(variant({ priceCents: 1500 }));
  const live = failureRow(ad({ retry_attempts: 1 }), fields, "new-hash", "Placid 500", 1);
  assert.equal(live.status, "active");
  assert.equal(live.cloudinary_url, ad().cloudinary_url);
  assert.equal(live.render_input_hash, ad().render_input_hash); // old hash: the retry still sees a change
  assert.equal(live.price_cents, 1500);                         // feed price matches the store
  assert.deepEqual([live.needs_retry, live.retry_attempts, live.last_error], [true, 2, "Placid 500"]);
  assert.equal("rendered_at" in live, false);

  const first = failureRow(null, fields, "h", "Placid 500", 9);
  assert.deepEqual([first.status, first.variant_id, first.needs_retry, first.retry_attempts], ["failed", 9, true, 1]);
});
