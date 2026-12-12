import type { QueueItem } from "./types";

// One queued revision, start to finish, with its effects passed in so the rule below has tests:
// the revision is consumed only after the render returned (a durable result: written, refused,
// failure recorded on the row, or nothing to do). If anything throws first, e.g. Shopify or
// Postgres is down, the claim is released and the revision stays queued for another attempt,
// so a forced template refresh can't be lost to an outage.
export type ItemDeps<O> = {
  take: (item: QueueItem) => Promise<{ owner: string; force: boolean } | null>;
  render: (variantId: number, opts: { force: boolean; owner: string }) => Promise<O>;
  finish: (item: QueueItem, owner: string, consume: boolean) => Promise<unknown>;
};

export async function runItem<O>(item: QueueItem, deps: ItemDeps<O>): Promise<O | "busy"> {
  const taken = await deps.take(item);
  if (!taken) return "busy";
  let done = false;
  try {
    // force comes from the locked queue row, not the copy the caller read earlier.
    const out = await deps.render(item.variant_id, { force: taken.force, owner: taken.owner });
    done = true;
    return out;
  } finally {
    await deps.finish(item, taken.owner, done);
  }
}
