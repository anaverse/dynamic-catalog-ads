import { createHash, timingSafeEqual } from "node:crypto";

// Compare fixed-length digests so neither the secret's length nor a matching prefix shows up
// in response timing. Trim both sides so a stray newline from provisioning (e.g.
// `openssl | vercel env add`) doesn't cause silent 401s.
export function bearerMatches(header: string | null, secret: string): boolean {
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest((header ?? "").trim()), digest(`Bearer ${secret.trim()}`));
}
