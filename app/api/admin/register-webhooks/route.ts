import { NextResponse } from "next/server";
import { isAuthorizedRequest } from "@/lib/auth";
import { ensureWebhookRegistered } from "@/lib/shopify";

export const runtime = "nodejs";
export const maxDuration = 30;

// One-shot setup: register Shopify webhooks pointing at our callback URL.
// POST /api/admin/register-webhooks with Bearer token.
export async function POST(req: Request) {
  if (!isAuthorizedRequest(req)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const origin = new URL(req.url).origin;
  const callbackUrl = `${origin}/api/webhook/shopify`;
  const topics = ["PRODUCTS_UPDATE", "PRODUCTS_DELETE"];

  const results: Array<{ topic: string; id?: string; created?: boolean; error?: string }> = [];
  for (const topic of topics) {
    try {
      const r = await ensureWebhookRegistered(topic, callbackUrl);
      results.push({ topic, ...r });
    } catch (err) {
      results.push({ topic, error: err instanceof Error ? err.message : String(err) });
    }
  }
  // Any failed topic fails the call, so a setup script can't report success without webhooks.
  const ok = results.every((r) => !r.error);
  return NextResponse.json({ ok, callbackUrl, results }, { status: ok ? 200 : 502 });
}
