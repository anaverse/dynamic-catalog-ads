import { NextResponse } from "next/server";
import { isAuthorizedRequest } from "@/lib/auth";
import { enqueue, getState, listRetryVariantIds, setState } from "@/lib/supabase";
import { deadlineFor, drainQueue } from "@/lib/queue";
import { discover, reconcileManifest } from "@/lib/sync";

export const runtime = "nodejs";
export const maxDuration = 300;

const SINCE_KEY = "recent_since";
const OVERLAP_MS = 10 * 60 * 1000; // re-read a little of the previous window: clock skew, late writes

// Hourly safety net, independent of webhooks. Each step has its own slice of the time budget,
// so none of them can starve the others:
//  1. render what is already queued (half the budget): queued work is never stuck behind discovery
//  2. every render that failed earlier, however old, goes back in the queue
//  3. products edited since the last completed scan, whatever their status, a product at a time;
//     an unfinished scan resumes next hour from the last product it saved
//  4. a slice of the live manifest checked against Shopify: deletions, drafts, sell-outs and
//     removed photos leave the feeds even if their webhook never arrived
//  5. render again with whatever time is left
export async function GET(req: Request) {
  if (!isAuthorizedRequest(req)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const startedAt = Date.now();
  const deadline = deadlineFor(maxDuration, startedAt);
  const at = (share: number) => startedAt + (deadline - startedAt) * share;

  const first = await drainQueue(at(0.5));

  const retries = await listRetryVariantIds();
  await enqueue(retries);

  // The window start is saved before the first scan begins, so an unfinished first scan keeps the
  // same search (and resumes from its cursor) instead of restarting with a new window every hour.
  let saved = await getState(SINCE_KEY);
  if (saved === null) {
    saved = String(startedAt - 2 * 60 * 60 * 1000);
    await setState(SINCE_KEY, saved);
  }
  const since = Number(saved);
  const sinceIso = new Date(since).toISOString();
  const recent = await discover("recent_scan", `updated_at:>='${sinceIso}'`, at(0.7));
  // Move the window forward only once a scan has covered it completely.
  if (recent.done) await setState(SINCE_KEY, String(recent.startedAt - OVERLAP_MS));

  const reconcile = await reconcileManifest(at(0.85));
  const second = await drainQueue(deadline);

  return NextResponse.json({
    ok: true, sinceIso, recent, retries: retries.length, reconcile,
    rendered: first.rendered + second.rendered, failed: first.failed + second.failed,
    skipped: first.skipped + second.skipped, busy: first.busy + second.busy, errors: first.errors + second.errors, remaining: second.remaining,
  });
}
