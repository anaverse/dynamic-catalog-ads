import { env } from "./env";
import type { FeedSettings } from "./feeds";

export function feedSettings(): FeedSettings {
  return {
    storeUrl: env.STORE_URL,
    brand: env.BRAND_NAME,
    country: env.COUNTRY,
    googleProductCategory: env.GOOGLE_PRODUCT_CATEGORY,
  };
}
