import { z } from "zod";

const schema = z.object({
  // Store
  STORE_URL: z.string().url(),                 // public storefront, e.g. https://example-store.com
  BRAND_NAME: z.string().min(1),
  CURRENCY: z.string().length(3).default("USD"),
  COUNTRY: z.string().length(2).default("US"), // used in Google offer ids
  GOOGLE_PRODUCT_CATEGORY: z.string().default(""),

  // Shopify (custom app with read_products + webhook access)
  SHOPIFY_STORE: z.string().min(1),            // the .myshopify.com domain
  SHOPIFY_ADMIN_TOKEN: z.string().min(1),
  SHOPIFY_WEBHOOK_SECRET: z.string().min(1),

  // Placid: one template per aspect ratio, all exposing the same layers
  PLACID_API_KEY: z.string().min(1),
  PLACID_TEMPLATE_4X5: z.string().min(1),
  PLACID_TEMPLATE_1X1: z.string().min(1),
  PLACID_TEMPLATE_9X16: z.string().min(1),

  CLOUDINARY_CLOUD_NAME: z.string().min(1),
  CLOUDINARY_API_KEY: z.string().min(1),
  CLOUDINARY_API_SECRET: z.string().min(1),
  CLOUDINARY_FOLDER: z.string().default("catalog-ads"),

  SUPABASE_URL: z.string().url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),

  CRON_SECRET: z.string().min(1),
});

export type Env = z.infer<typeof schema>;

// Parsed on first access, not at import, so `next build` works before env vars exist.
let _cached: Env | null = null;
function load(): Env {
  if (_cached) return _cached;
  _cached = schema.parse(process.env);
  return _cached;
}

export const env = new Proxy({} as Env, {
  get(_t, key: string) {
    return load()[key as keyof Env];
  },
});
