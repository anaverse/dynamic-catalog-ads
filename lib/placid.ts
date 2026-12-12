import { env } from "./env";

const PLACID_BASE = "https://api.placid.app/api/rest";

type PlacidLayer = { image?: string; text?: string; hide?: boolean };

export type PlacidRenderInput = {
  templateUuid: string;
  layers: Record<string, PlacidLayer>;
};

type PlacidResponse = {
  id: string;
  status: "queued" | "finished" | "error";
  image_url: string | null;
  error?: string;
};

// Render synchronously (create_now=true). For high-volume batches we'd switch to
// webhook_success + async reconcile, but per-variant renders stay under Placid's sync budget.
export async function renderViaPlacid({ templateUuid, layers }: PlacidRenderInput): Promise<string> {
  const res = await fetch(`${PLACID_BASE}/images`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${env.PLACID_API_KEY}`,
    },
    body: JSON.stringify({ template_uuid: templateUuid, layers, create_now: true }),
  });
  if (!res.ok) throw new Error(`Placid ${res.status}: ${await res.text()}`);
  const job = (await res.json()) as PlacidResponse;

  if (job.status === "finished" && job.image_url) return job.image_url;
  if (job.status === "error") throw new Error(`Placid error: ${job.error ?? "unknown"}`);

  // Poll until finished — Placid usually resolves in 2–5s.
  return await pollPlacid(job.id);
}

async function pollPlacid(id: string, maxAttempts = 20, delayMs = 500): Promise<string> {
  for (let i = 0; i < maxAttempts; i++) {
    await new Promise((r) => setTimeout(r, delayMs));
    const res = await fetch(`${PLACID_BASE}/images/${id}`, {
      headers: { Authorization: `Bearer ${env.PLACID_API_KEY}` },
    });
    if (!res.ok) throw new Error(`Placid poll ${res.status}: ${await res.text()}`);
    const job = (await res.json()) as PlacidResponse;
    if (job.status === "finished" && job.image_url) return job.image_url;
    if (job.status === "error") throw new Error(`Placid error: ${job.error ?? "unknown"}`);
  }
  throw new Error(`Placid render timed out after ${(maxAttempts * delayMs) / 1000}s`);
}

// Fetch template metadata — used on first-run to confirm layer names match our payload contract.
export async function fetchTemplate(templateUuid: string) {
  const res = await fetch(`${PLACID_BASE}/templates/${templateUuid}`, {
    headers: { Authorization: `Bearer ${env.PLACID_API_KEY}` },
  });
  if (!res.ok) throw new Error(`Placid template ${res.status}: ${await res.text()}`);
  return res.json();
}
