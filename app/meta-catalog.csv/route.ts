import { listActiveForFeed } from "@/lib/supabase";
import { META_COLUMNS, metaRow, toCsv } from "@/lib/feeds";
import { feedSettings } from "@/lib/feed-settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic"; // Meta fetches on a schedule; always serve current prices

// Point a Meta Commerce Manager data feed at this URL with an hourly schedule.
// Spec: https://developers.facebook.com/docs/commerce-platform/catalog/fields
export async function GET() {
  const s = feedSettings();
  const rows = (await listActiveForFeed()).filter((r) => r.cloudinary_url).map((r) => metaRow(r, s));
  return new Response(toCsv(META_COLUMNS, rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Cache-Control": "public, max-age=60, s-maxage=60",
      "Content-Disposition": 'inline; filename="meta-catalog.csv"',
    },
  });
}
