import { test } from "node:test";
import assert from "node:assert/strict";
import { placidLayers, renderInputHash, templatesFrom } from "../lib/templates.ts";
import { variant } from "./fixtures.ts";

const T = templatesFrom({ PLACID_TEMPLATE_4X5: "a", PLACID_TEMPLATE_1X1: "b", PLACID_TEMPLATE_9X16: "c" });

test("4:5 comes first so it becomes Meta's primary image", () => {
  assert.deepEqual(T.map((t) => t.ratio), ["4:5", "1:1", "9:16"]);
});

test("hash ignores stock but changes with price, currency, image or template", async () => {
  const base = await renderInputHash(variant(), T);
  assert.equal(await renderInputHash(variant({ inventoryQty: 1 }), T), base);
  assert.notEqual(await renderInputHash(variant({ priceCents: 2400 }), T), base);
  assert.notEqual(await renderInputHash(variant({ currency: "EUR" }), T), base);
  assert.notEqual(await renderInputHash(variant({ imageUrl: "https://img/2.jpg" }), T), base);
  const swapped = templatesFrom({ PLACID_TEMPLATE_4X5: "z", PLACID_TEMPLATE_1X1: "b", PLACID_TEMPLATE_9X16: "c" });
  assert.notEqual(await renderInputHash(variant(), swapped), base);
});

test("layers show the was-price only on sale and hide Shopify's 'Default Title'", () => {
  const sale = placidLayers(variant({ priceCents: 1999, compareAtCents: 2999 }));
  assert.deepEqual(sale.price, { text: "$19.99" });
  assert.deepEqual(sale.was_price, { text: "$29.99" });
  const plain = placidLayers(variant({ variantTitle: "Default Title" }));
  assert.deepEqual(plain.was_price, { hide: true });
  assert.deepEqual(plain.variant, { text: "" });
});

test("the creative's price uses the variant's currency", () => {
  assert.deepEqual(placidLayers(variant({ priceCents: 1999, currency: "EUR" })).price, { text: "€19.99" });
  assert.deepEqual(placidLayers(variant({ priceCents: 1999, currency: "GBP" })).price, { text: "£19.99" });
});
