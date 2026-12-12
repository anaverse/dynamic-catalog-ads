import { fetchProductStates, productsPage, type ProductVariants } from "./shopify";
import { saveProductState, enqueue, getState, listActivePage, setState } from "./supabase";
import { eligibleVariants, reconcileRows } from "./plan";

// Record a product's state in Postgres: rows no longer eligible leave the feeds, and (unless
// told otherwise) eligible variants are queued for a render decision. The snapshot also stops
// any render that started earlier from putting a removed variant back.
export async function syncProduct(p: ProductVariants, opts: { enqueue?: boolean; force?: boolean } = {}): Promise<number> {
  const eligible = eligibleVariants(p);
  // A stale read the database discarded must not queue paid renders either.
  if (await saveProductState(p.productId, p.status, eligible, p.observedAt) < 0) return 0;
  if (opts.enqueue !== false && eligible.length > 0) await enqueue(eligible, opts.force);
  return eligible.length;
}

// A product Shopify no longer has. `observedAt` defaults to now: call it after the read or
// delivery that showed the product gone, so any read that began earlier is older than it.
export async function productDeleted(productId: number, observedAt = new Date()): Promise<number> {
  return Math.max(0, await saveProductState(productId, "DELETED", [], observedAt));
}

// ---- Discovery: products matching a search, a page at a time ---------------------------------

type Discovery = { query: string; cursor: string | null; startedAt: number };

// Walk a Shopify search until done or `deadline`, syncing one product at a time. Progress (the
// cursor of the last product synced) is saved after every product, so the next call resumes
// exactly there instead of starting over, even when one page doesn't fit in a run. `startedAt` is
// when the current walk began (it can span several runs).
export async function discover(
  key: string, query: string, deadline: number, opts: { force?: boolean } = {},
): Promise<{ products: number; queued: number; done: boolean; startedAt: number }> {
  const raw = await getState(key);
  const saved = raw ? (JSON.parse(raw) as Discovery) : null;
  // Resume only an unfinished walk of the same search; anything else starts fresh.
  const resume = saved && saved.query === query && saved.cursor !== null;
  let cursor = resume ? saved!.cursor : null;
  const startedAt = resume ? saved!.startedAt : Date.now();
  const totals = { products: 0, queued: 0, done: false, startedAt };
  const save = (c: string | null) => setState(key, JSON.stringify({ query, cursor: c, startedAt } satisfies Discovery));
  for (;;) {
    if (Date.now() >= deadline) return totals;
    const page = await productsPage(query, cursor);
    for (const ref of page.products) {
      if (Date.now() >= deadline) return totals;
      totals.queued += await syncProduct(await ref.load(), { force: opts.force });
      totals.products++;
      cursor = ref.cursor;
      await save(cursor);
    }
    if (!page.hasNextPage) {
      await save(null);
      totals.done = true;
      return totals;
    }
  }
}

// ---- Reconcile: the live manifest against Shopify --------------------------------------------

const CURSOR_KEY = "reconcile_cursor";
const PAGE = 200;

// Walk the active manifest against Shopify, a page at a time, until `deadline`. The cursor is
// saved after each page, so a large catalog is covered over several runs instead of timing out.
export async function reconcileManifest(deadline: number): Promise<{ checked: number; archived: number; requeued: number; wrapped: boolean }> {
  let after = Number((await getState(CURSOR_KEY)) ?? 0);
  const totals = { checked: 0, archived: 0, requeued: 0, wrapped: false };
  while (Date.now() < deadline) {
    const rows = (await listActivePage(after, PAGE)).map((r) => ({ ...r, variant_id: Number(r.variant_id), product_id: Number(r.product_id) }));
    if (rows.length > 0) {
      const productIds = [...new Set(rows.map((r) => r.product_id))];
      const products = await fetchProductStates(productIds);
      const { archive, recheck } = reconcileRows(rows, products);
      // Archiving goes through the product snapshot, so a render already in flight can't undo it.
      for (const id of productIds) {
        const p = products.get(id);
        if (p) await syncProduct(p, { enqueue: false });
        else await productDeleted(id);
      }
      await enqueue(recheck);
      totals.checked += rows.length;
      totals.archived += archive.length;
      totals.requeued += recheck.length;
    }
    // Only an empty page ends the pass; a short page may just be a capped response.
    after = rows.length === 0 ? 0 : rows[rows.length - 1].variant_id;
    await setState(CURSOR_KEY, String(after));
    if (after === 0) {
      totals.wrapped = true; // one full pass done; the next run starts from the top
      break;
    }
  }
  return totals;
}
