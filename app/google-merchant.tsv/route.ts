import { listActiveForFeed } from "@/lib/supabase";
import { GOOGLE_COLUMNS, googleRow, toTsv } from "@/lib/feeds";
import { feedSettings } from "@/lib/feed-settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Add as a scheduled-fetch primary feed in Google Merchant Center.
// Uses the clean product photo, never the branded creative (see lib/feeds.ts).
// Spec: https://support.google.com/merchants/answer/7052112
export async function GET() {
  const s = feedSettings();
  const rows = (await listActiveForFeed()).map((r) => googleRow(r, s));
  return new Response(toTsv(GOOGLE_COLUMNS, rows), {
    headers: {
      "Content-Type": "text/tab-separated-values; charset=utf-8",
      "Cache-Control": "public, max-age=60, s-maxage=60",
      "Content-Disposition": 'inline; filename="google-merchant.tsv"',
    },
  });
}
