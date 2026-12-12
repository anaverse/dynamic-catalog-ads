import { renderVariant, type RenderOutcome } from "./render";
import { runItem } from "./run-item";
import { finishRender, nextQueued, queueLength, takeRender, type QueueItem } from "./supabase";

export type DrainSummary = { rendered: number; skipped: number; failed: number; busy: number; errors: number; remaining: number };

// Longer than any route's maxDuration (300s), so a claim only expires once the worker holding
// it has certainly been stopped. Nobody can take over from a worker that is still running.
export const CLAIM_LEASE_SECONDS = 600;

// Take one queued revision, run it, and finish it (see runItem for when it is consumed). "busy"
// means the revision was already taken or replaced, or another worker holds the variant: the
// item (if still there) stays queued.
export async function processItem(item: QueueItem): Promise<RenderOutcome> {
  const out = await runItem(item, {
    take: (i) => takeRender(i, CLAIM_LEASE_SECONDS),
    render: renderVariant,
    finish: finishRender,
  });
  return out === "busy" ? { status: "busy", variantId: item.variant_id } : out;
}

// Work through the render queue until `deadline` (epoch ms). Whatever is left stays queued for
// the next drain, so a bulk edit bigger than one function run is finished, not dropped.
export async function drainQueue(deadline: number): Promise<DrainSummary> {
  const summary: DrainSummary = { rendered: 0, skipped: 0, failed: 0, busy: 0, errors: 0, remaining: 0 };
  // Keyed by revision: a variant re-queued with a newer revision is worth another try this run.
  const busy = new Set<string>();
  const key = (i: QueueItem) => `${i.variant_id}:${i.revision}`;
  while (Date.now() < deadline) {
    const batch = (await nextQueued(50 + busy.size)).filter((i) => !busy.has(key(i)));
    if (batch.length === 0) break;
    for (const item of batch) {
      if (Date.now() >= deadline) break;
      try {
        const out = await processItem(item);
        summary[out.status]++;
        if (out.status === "busy") busy.add(key(item));
      } catch (err) {
        // The item stays queued (see processItem); don't retry it again in this run.
        console.error("[render-queue] error, left queued", item.variant_id, err);
        summary.errors++;
        busy.add(key(item));
      }
    }
  }
  summary.remaining = await queueLength();
  return summary;
}

// Leave headroom under a route's maxDuration for the render already in flight (~30s worst case).
export function deadlineFor(maxDurationSeconds: number, startedAt = Date.now()): number {
  return startedAt + Math.max(5, maxDurationSeconds - 40) * 1000;
}
