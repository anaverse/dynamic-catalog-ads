import { NextResponse, after } from "next/server";
import { verifyWebhookHmac, fetchProductStates } from "@/lib/shopify";
import { enqueue, recordWebhook, webhookSeen } from "@/lib/supabase";
import { deadlineFor, drainQueue } from "@/lib/queue";
import { productDeleted, syncProduct } from "@/lib/sync";

export const runtime = "nodejs";
export const maxDuration = 60;

// Shopify webhook shapes we handle:
//  - products/update: queue every variant (price/title/image/status may have changed)
//  - products/delete: record the deletion; its rows leave the feeds and no render in flight
//    can put them back
//
// The response goes out as soon as the work is recorded. Rendering happens after it, within
// this run's time budget; anything left is finished by the hourly cron.
type ShopifyProductPayload = {
  id: number;
  variants?: Array<{ id: number }>;
};

export async function POST(req: Request) {
  const startedAt = Date.now();
  const raw = await req.text();
  const headerHmac = req.headers.get("x-shopify-hmac-sha256");
  const topic = req.headers.get("x-shopify-topic") ?? "";
  const deliveryId = req.headers.get("x-shopify-webhook-id");

  if (!headerHmac || !(await verifyWebhookHmac(raw, headerHmac))) {
    // 401 tells Shopify not to retry (bad auth won't self-heal); log loudly though.
    console.error("[shopify-webhook] HMAC verification failed", { topic });
    return NextResponse.json({ error: "invalid hmac" }, { status: 401 });
  }

  let body: ShopifyProductPayload;
  try {
    body = JSON.parse(raw) as ShopifyProductPayload;
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }

  // A retried delivery of something already recorded is acknowledged and ignored.
  if (deliveryId && (await webhookSeen(deliveryId))) {
    return NextResponse.json({ ok: true, topic, duplicate: true });
  }

  if (topic === "products/delete") {
    const archived = await productDeleted(body.id, new Date(startedAt));
    if (deliveryId) await recordWebhook(deliveryId, topic);
    return NextResponse.json({ ok: true, topic, archived });
  }

  const variantIds = (body.variants ?? []).map((v) => v.id);
  if (topic !== "products/update" || variantIds.length === 0) {
    // Acknowledge so Shopify doesn't retry — topic unsupported or payload has no variants.
    return NextResponse.json({ ok: true, topic, skipped: true });
  }

  // Queue first, record the delivery second: if queueing fails Shopify retries, and queueing
  // the same variants twice is harmless.
  await enqueue(variantIds);
  if (deliveryId) await recordWebhook(deliveryId, topic);

  after(async () => {
    // Shopify's own variant list, not the payload's, decides which rows leave the feeds: it
    // also covers payloads that arrive out of order.
    const product = (await fetchProductStates([body.id])).get(body.id);
    if (product) await syncProduct(product, { enqueue: false }); // the payload's variants are already queued
    else await productDeleted(body.id);
    await drainQueue(deadlineFor(maxDuration, startedAt));
  });

  return NextResponse.json({ ok: true, topic, queued: variantIds.length });
}
