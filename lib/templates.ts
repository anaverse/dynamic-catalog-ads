import type { VariantForRender } from "./types";

// One Placid template per aspect ratio. Order matters: 4:5 is emitted as Meta's
// `image_link` (best for feed placements); 1:1 and 9:16 go in `additional_image_link`
// so Meta picks the right ratio per placement (Stories/Reels 9:16, Marketplace 1:1).
export type TemplateRatio = "4:5" | "1:1" | "9:16";
export type Template = { uuid: string; size: string; ratio: TemplateRatio };

export function templatesFrom(e: { PLACID_TEMPLATE_4X5: string; PLACID_TEMPLATE_1X1: string; PLACID_TEMPLATE_9X16: string }): Template[] {
  return [
    { uuid: e.PLACID_TEMPLATE_4X5, size: "1080x1350", ratio: "4:5" },
    { uuid: e.PLACID_TEMPLATE_1X1, size: "1080x1080", ratio: "1:1" },
    { uuid: e.PLACID_TEMPLATE_9X16, size: "1080x1920", ratio: "9:16" },
  ];
}

// Hash only what appears on the creative, so a stock-count change never triggers a
// re-render. Template ids are included so swapping a template re-renders everything, and
// the currency because it is printed on the creative.
export async function renderInputHash(v: VariantForRender, templates: Template[]): Promise<string> {
  const payload = [
    templates.map((t) => t.uuid).join(":"),
    v.title,
    v.variantTitle,
    v.priceCents,
    v.compareAtCents ?? "",
    v.currency,
    v.imageUrl,
  ].join("|");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
  return Buffer.from(digest).toString("hex");
}

// The symbol comes from the variant's currency, so a EUR store never shows "$" on a creative
// next to a feed price in euros.
export function money(cents: number, currency: string): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(cents / 100);
}

// The layer contract every template must expose. Same payload for every size.
export function placidLayers(v: VariantForRender) {
  const onSale = v.compareAtCents !== null && v.compareAtCents > v.priceCents;
  return {
    title: { text: v.title },
    variant: { text: v.variantTitle === "Default Title" ? "" : v.variantTitle },
    price: { text: money(v.priceCents, v.currency) },
    // Templates without a was-price layer simply ignore it.
    was_price: onSale ? { text: money(v.compareAtCents!, v.currency) } : { hide: true },
    img: { image: v.imageUrl },
  };
}
