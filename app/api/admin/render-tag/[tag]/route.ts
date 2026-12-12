import { NextResponse } from "next/server";
import { isAuthorizedRequest } from "@/lib/auth";
import { deadlineFor, drainQueue } from "@/lib/queue";
import { discover } from "@/lib/sync";

export const runtime = "nodejs";
export const maxDuration = 300; // batch renders can take minutes

// Batch-render every variant of products matching a Shopify tag.
// POST /api/admin/render-tag/summer-sale?force=1  with Bearer token.
// Products are found a page at a time and queued as they arrive. If the tag has more products
// than one run can list, the response says done: false; call it again to continue from where
// it stopped. Renders that don't fit are finished by the hourly cron.
export async function POST(
  req: Request,
  { params }: { params: Promise<{ tag: string }> },
) {
  if (!isAuthorizedRequest(req)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const startedAt = Date.now();
  const deadline = deadlineFor(maxDuration, startedAt);

  const { tag } = await params;
  const force = new URL(req.url).searchParams.get("force") === "1";
  const found = await discover(`tag_scan:${tag}`, `tag:${JSON.stringify(tag)} status:active`,
    startedAt + (deadline - startedAt) / 2, { force });

  const summary = await drainQueue(deadline);
  return NextResponse.json({ ok: true, tag, force, ...found, ...summary });
}
