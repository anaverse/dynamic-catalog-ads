import { env } from "./env";
import { fetchVariant } from "./shopify";
import { renderViaPlacid } from "./placid";
import { uploadRenderedAd } from "./cloudinary";
import { getManifestRow, updateManifest, writeManifest } from "./supabase";
import { failureRow, feedFields, planRender } from "./plan";
import { placidLayers, renderInputHash, templatesFrom, type TemplateRatio } from "./templates";

export type RenderOutcome =
  | { status: "skipped"; reason: string; variantId: number }
  | { status: "busy"; variantId: number }          // another worker holds the variant, or the request was stale
  | { status: "rendered"; variantId: number; urls: Record<TemplateRatio, string> }
  | { status: "failed"; variantId: number; error: string };

// Runs one variant for the worker that owns its claim (see processItem in queue.ts). Everything
// here happens after the claim was taken, so the Shopify read is at least as new as the claim,
// and Postgres refuses the final write if the claim was lost or the product was removed since.
// Idempotent: when nothing on the creative changed, no render or upload happens. Pass force
// after a template redesign, since the hash only sees product data, not the template's design.
export async function renderVariant(variantId: number, opts: { force?: boolean; owner: string }): Promise<RenderOutcome> {
  const templates = templatesFrom(env);
  const variant = await fetchVariant(`gid://shopify/ProductVariant/${variantId}`);
  const existing = await getManifestRow(variantId);
  const hash = variant ? await renderInputHash(variant, templates) : null;
  const plan = planRender(variant, existing, hash, opts.force);

  switch (plan.action) {
    case "skip":
      return { status: "skipped", reason: plan.reason, variantId };
    case "archive": {
      if (existing && existing.status !== "archived") {
        const r = await updateManifest(opts.owner, variantId, { status: "archived", needs_retry: false, last_error: null });
        if (r === "lost-claim") return { status: "skipped", reason: r, variantId };
      }
      return { status: "skipped", reason: plan.reason, variantId };
    }
    case "refresh": {
      const r = await updateManifest(opts.owner, variantId, feedFields(variant!));
      return { status: "skipped", reason: r === "ok" ? "feed-fields-updated" : r, variantId };
    }
    case "noop":
      return { status: "skipped", reason: "no-change", variantId };
  }

  // Paid work starts here.
  const v = variant!;
  const generation = Date.now().toString(36);
  let urls: Record<TemplateRatio, string>;
  try {
    // Sequential on purpose: parallel renders across a bulk product edit hit Placid's rate limit.
    urls = {} as Record<TemplateRatio, string>;
    for (const tpl of templates) {
      const rendered = await renderViaPlacid({ templateUuid: tpl.uuid, layers: placidLayers(v) });
      urls[tpl.ratio] = await uploadRenderedAd(rendered, variantId, tpl.size, generation, v.tags);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const written = await writeManifest(opts.owner, failureRow(existing, feedFields(v), hash!, msg, v.variantId));
    if (written !== "ok") return { status: "skipped", reason: written, variantId };
    return { status: "failed", variantId, error: msg };
  }

  // All three URLs switch in one write, only after every size exists.
  const written = await writeManifest(opts.owner, {
    variant_id: v.variantId, ...feedFields(v), render_input_hash: hash!,
    cloudinary_url: urls["4:5"], cloudinary_url_1x1: urls["1:1"], cloudinary_url_9x16: urls["9:16"],
    status: "active", last_error: null, needs_retry: false, retry_attempts: 0,
  });
  if (written !== "ok") return { status: "skipped", reason: written, variantId }; // lost-claim | removed
  return { status: "rendered", variantId, urls };
}
