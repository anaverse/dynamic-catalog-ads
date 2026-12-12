import { NextResponse } from "next/server";
import { isAuthorizedRequest } from "@/lib/auth";
import { enqueue, nextQueued } from "@/lib/supabase";
import { processItem } from "@/lib/queue";

export const runtime = "nodejs";
export const maxDuration = 60; // three Placid renders + uploads comfortably under this

// Manual trigger — POST /api/render/{variantId} with Bearer token.
// Useful for: backfilling first-time renders, re-rendering after a template tweak.
// Goes through the queue like every other trigger, so it shares the same one-renderer rule.
export async function POST(
  req: Request,
  { params }: { params: Promise<{ variantId: string }> },
) {
  if (!isAuthorizedRequest(req)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const { variantId: raw } = await params;
  const variantId = Number(raw);
  if (!Number.isSafeInteger(variantId) || variantId <= 0) {
    return NextResponse.json({ error: "invalid variantId" }, { status: 400 });
  }

  const force = new URL(req.url).searchParams.get("force") === "1";
  await enqueue([variantId], force);
  const [item] = await nextQueued(1, variantId);
  const outcome = item ? await processItem(item) : { status: "busy" as const, variantId };
  // 409: another trigger is rendering this variant right now; it stays queued for the next run.
  const httpStatus = outcome.status === "failed" ? 500 : outcome.status === "busy" ? 409 : 200;
  return NextResponse.json(outcome, { status: httpStatus });
}
