import { NextResponse } from "next/server";
import { isAuthorizedRequest } from "@/lib/auth";
import { fetchTemplate } from "@/lib/placid";

export const runtime = "nodejs";

// One-shot admin probe: GET /api/admin/template/{uuid} with Bearer token.
// Returns the Placid template schema so we can confirm layer names before rendering.
// Use it to confirm a new template exposes the layer names in lib/templates.ts.
export async function GET(
  req: Request,
  { params }: { params: Promise<{ uuid: string }> },
) {
  if (!isAuthorizedRequest(req)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const { uuid } = await params;
  const template = await fetchTemplate(uuid);
  return NextResponse.json(template);
}
