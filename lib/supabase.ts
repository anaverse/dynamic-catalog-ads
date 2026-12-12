import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env } from "./env";
import type { QueueItem, RenderedAd } from "./types";

// Lazy client — avoids triggering env proxy during Next.js build-time page data collection.
let _client: SupabaseClient | null = null;
export function getSupabase(): SupabaseClient {
  if (_client) return _client;
  _client = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return _client;
}

export type { RenderedAd };

// PostgREST caps each response (1,000 rows by default), so every list read pages by
// variant_id: a stable key that new rows can't shift the way an offset can.
const PAGE = 1000;

export async function getManifestRow(variantId: number) {
  const { data, error } = await getSupabase()
    .from("rendered_ads")
    .select("*")
    .eq("variant_id", variantId)
    .maybeSingle();
  if (error) throw error;
  return data as RenderedAd | null;
}

// Change some fields of an existing row on behalf of a claim owner, leaving the creatives alone:
// archiving, or refreshing feed-only fields. Postgres refuses anything but archiving as a status
// change, so this can never put a removed variant back (see update_manifest in 002).
export type UpdateResult = "ok" | "lost-claim" | "missing";
export async function updateManifest(owner: string, variantId: number, patch: Partial<RenderedAd>): Promise<UpdateResult> {
  const { data, error } = await getSupabase().rpc("update_manifest", { p_owner: owner, p_variant: variantId, p_patch: patch });
  if (error) throw error;
  return data as UpdateResult;
}

// Full manifest write on behalf of a render claim. Postgres refuses it when the claim was lost
// or the product/variant was removed after the claim started (see write_manifest in 002).
export type WriteResult = "ok" | "lost-claim" | "removed";
export async function writeManifest(owner: string, row: Omit<RenderedAd, "rendered_at">): Promise<WriteResult> {
  const { data, error } = await getSupabase().rpc("write_manifest", {
    p_owner: owner, p_row: { ...row, rendered_at: new Date().toISOString() },
  });
  if (error) throw error;
  return data as WriteResult;
}

// Record a product's current state and archive its rows that may no longer be in the feeds.
// Ids go in the request body, so size doesn't matter.
// Returns rows archived, or -1 when the observation is older than the one already stored
// (the database ignored it, so callers must not act on it).
export async function saveProductState(productId: number, status: string, eligible: number[], observedAt: Date): Promise<number> {
  const { data, error } = await getSupabase().rpc("apply_product_state", {
    p_product: productId, p_status: status, p_eligible: eligible, p_observed_at: observedAt.toISOString(),
  });
  if (error) throw error;
  return Number(data ?? 0);
}

// One page of rows after `afterVariantId`, in variant_id order.
async function page<T>(columns: string, filter: (q: any) => any, afterVariantId: number, limit = PAGE): Promise<T[]> {
  const q = getSupabase().from("rendered_ads").select(columns).gt("variant_id", afterVariantId).order("variant_id").limit(limit);
  const { data, error } = await filter(q);
  if (error) throw error;
  return (data ?? []) as T[];
}

// Read until an empty page. A short page is not proof of the end: a project can cap responses
// below the requested limit.
async function all<T extends { variant_id: number }>(columns: string, filter: (q: any) => any): Promise<T[]> {
  const out: T[] = [];
  for (let after = 0; ; ) {
    const rows = await page<T>(columns, filter, after);
    if (rows.length === 0) return out;
    out.push(...rows);
    after = Number(rows[rows.length - 1].variant_id);
  }
}

export async function listActiveForFeed(): Promise<RenderedAd[]> {
  return all<RenderedAd>("*", (q) => q.eq("status", "active"));
}

// Rows whose last render failed: first renders that never succeeded, and re-renders that
// failed while the previous generation kept serving. The hourly cron retries them.
export async function listRetryVariantIds(): Promise<number[]> {
  const rows = await all<{ variant_id: number }>("variant_id", (q) => q.or("needs_retry.eq.true,status.eq.failed"));
  return rows.map((r) => Number(r.variant_id));
}

export type ReconcileRow = Pick<RenderedAd, "variant_id" | "product_id" | "inventory_qty">;
export async function listActivePage(afterVariantId: number, limit: number): Promise<ReconcileRow[]> {
  return page<ReconcileRow>("variant_id, product_id, inventory_qty", (q) => q.eq("status", "active"), afterVariantId, limit);
}

// ---- Webhook dedupe -------------------------------------------------------------------

export async function webhookSeen(id: string): Promise<boolean> {
  const { data, error } = await getSupabase().from("webhook_events").select("id").eq("id", id).maybeSingle();
  if (error) throw error;
  return data !== null;
}

export async function recordWebhook(id: string, topic: string): Promise<void> {
  const { error } = await getSupabase().from("webhook_events").upsert({ id, topic }, { onConflict: "id", ignoreDuplicates: true });
  if (error) throw error;
}

// ---- Render queue and claims ------------------------------------------------------------

export type { QueueItem };

export async function enqueue(variantIds: number[], force = false): Promise<void> {
  for (let i = 0; i < variantIds.length; i += 1000) {
    const { error } = await getSupabase().rpc("enqueue_renders", { p_variants: variantIds.slice(i, i + 1000), p_force: force });
    if (error) throw error;
  }
}

// Oldest revisions first. Reading is not taking: takeRender decides who renders.
export async function nextQueued(limit: number, variantId?: number): Promise<QueueItem[]> {
  let q = getSupabase().from("render_queue").select("variant_id, force, revision").order("revision").limit(limit);
  if (variantId !== undefined) q = q.eq("variant_id", variantId);
  const { data, error } = await q;
  if (error) throw error;
  return (data ?? []).map((r) => ({ variant_id: Number(r.variant_id), force: r.force, revision: Number(r.revision) }));
}

export async function queueLength(): Promise<number> {
  const { count, error } = await getSupabase().from("render_queue").select("*", { count: "exact", head: true });
  if (error) throw error;
  return count ?? 0;
}

// Takes the exact queued revision together with the variant's claim. Returns the owner token and
// the force flag as stored on the locked queue row (not the possibly stale copy the caller read),
// or null if the revision is gone or replaced, or another worker holds the variant.
export async function takeRender(item: QueueItem, leaseSeconds: number): Promise<{ owner: string; force: boolean } | null> {
  const { data, error } = await getSupabase().rpc("take_render", {
    p_variant: item.variant_id, p_revision: item.revision, p_lease_seconds: leaseSeconds,
  });
  if (error) throw error;
  const row = (data as Array<{ owner: string; force: boolean }> | null)?.[0];
  return row ? { owner: row.owner, force: row.force } : null;
}

// Releases the claim if we still own it. consume = the render reached a durable result, so the
// exact revision taken is removed from the queue; otherwise it stays queued for another attempt.
export async function finishRender(item: QueueItem, owner: string, consume: boolean): Promise<boolean> {
  const { data, error } = await getSupabase().rpc("finish_render", {
    p_variant: item.variant_id, p_owner: owner, p_revision: item.revision, p_consume: consume,
  });
  if (error) throw error;
  return data === true;
}

// ---- Small persistent state ------------------------------------------------------------

export async function getState(key: string): Promise<string | null> {
  const { data, error } = await getSupabase().from("sync_state").select("value").eq("key", key).maybeSingle();
  if (error) throw error;
  return data?.value ?? null;
}

export async function setState(key: string, value: string): Promise<void> {
  const { error } = await getSupabase().from("sync_state").upsert({ key, value }, { onConflict: "key" });
  if (error) throw error;
}
