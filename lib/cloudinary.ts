import { v2 as cloudinary } from "cloudinary";
import { env } from "./env";

// Lazy configure — avoids env access during build-time collection.
let _configured = false;
function ensureConfigured() {
  if (_configured) return;
  cloudinary.config({
    cloud_name: env.CLOUDINARY_CLOUD_NAME,
    api_key: env.CLOUDINARY_API_KEY,
    api_secret: env.CLOUDINARY_API_SECRET,
    secure: true,
  });
  _configured = true;
}

// Cloudinary tag rules: alphanumeric + `_-:` only, max ~120 chars. Sanitize
// Shopify tags (which can contain spaces, punctuation, accents) before upload.
function sanitizeTags(tags: string[]): string[] {
  return tags
    .map((t) => t.trim().toLowerCase().replace(/[^a-z0-9_:-]+/g, "-").replace(/^-+|-+$/g, ""))
    .filter((t) => t.length > 0 && t.length <= 120);
}

// One public_id per (variant, size, generation). A re-render uploads under a new id and the
// manifest switches all three URLs in one update once every size has succeeded, so a feed
// never mixes generations and a failed render never touches the creatives Meta is serving.
// Old generations are left in place: Meta keeps fetching them until its next feed refresh.
// Tags are mirrored from Shopify so the Cloudinary UI can filter by collection/attribute.
export async function uploadRenderedAd(
  imageUrl: string,
  variantId: number,
  size: string,
  generation: string,
  tags: string[] = [],
): Promise<string> {
  ensureConfigured();
  const result = await cloudinary.uploader.upload(imageUrl, {
    folder: env.CLOUDINARY_FOLDER,
    public_id: `${variantId}_${size}_${generation}`,
    overwrite: false,
    resource_type: "image",
    format: "jpg",
    tags: sanitizeTags(tags),
  });
  return result.secure_url;
}
