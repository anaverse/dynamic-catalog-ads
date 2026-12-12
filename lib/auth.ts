import { env } from "./env";
import { bearerMatches } from "./bearer";

// Vercel cron pings with Authorization: Bearer {CRON_SECRET}. Same token guards
// manual-trigger endpoints so they aren't publicly accessible.
export function isAuthorizedRequest(req: Request): boolean {
  return bearerMatches(req.headers.get("authorization"), env.CRON_SECRET);
}
