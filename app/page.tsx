import { getSupabase } from "@/lib/supabase";

export const dynamic = "force-dynamic";

// Ops page: pipeline health at a glance. Not customer-facing.
export default async function Home() {
  const count = async (status: string) =>
    (await getSupabase().from("rendered_ads").select("*", { count: "exact", head: true }).eq("status", status)).count ?? 0;
  const [active, failed, archived] = await Promise.all([count("active"), count("failed"), count("archived")]);
  const retrying = (await getSupabase().from("rendered_ads").select("*", { count: "exact", head: true })
    .eq("status", "active").eq("needs_retry", true)).count ?? 0;
  const queued = (await getSupabase().from("render_queue").select("*", { count: "exact", head: true })).count ?? 0;

  return (
    <main style={{ maxWidth: 640 }}>
      <h1>Catalog ads pipeline</h1>
      <p>Branded creatives rendered from Shopify, served to Meta and Google.</p>
      <dl>
        <dt>Active variants</dt><dd><strong>{active}</strong></dd>
        <dt>Re-render failed, previous creatives still live (retried hourly)</dt><dd><strong>{retrying}</strong></dd>
        <dt>Never rendered successfully (retried hourly, not in feeds)</dt><dd><strong>{failed}</strong></dd>
        <dt>Waiting in the render queue</dt><dd><strong>{queued}</strong></dd>
        <dt>Archived (sold out, draft or deleted)</dt><dd><strong>{archived}</strong></dd>
      </dl>
      <p>Feeds: <a href="/meta-catalog.csv">/meta-catalog.csv</a> · <a href="/google-merchant.tsv">/google-merchant.tsv</a></p>
    </main>
  );
}
