# dynamic-catalog-ads

**Catalog ads that look designed, not scraped, and stay in sync with the store on their own.**

Most dynamic product ads show the same white-background product photo as every competitor in the feed. This pipeline gives every product a branded creative in three sizes, keeps it in step with Shopify (price, photo, stock), usually within a minute (a large bulk edit, or the one-time re-render after an upgrade, is worked through over the following hourly runs, which can take a few hours for a big catalog), and serves two feeds from one source of truth: designed creatives for Meta, clean photos for Google.

I built and ran the original for an e-commerce store's Meta catalog ads. This version is generic: point it at any Shopify store and any three templates.

![One sample product on sale as three creatives (4:5, 1:1, 9:16), with the Meta row pointing at the creatives and the Google row at the clean photo](docs/creatives-and-feeds.png)

*Illustrative creatives built on the template layer contract (title, variant, price, was-price, image) with a sample product; your own Placid templates set the look. The feed rows are the real `npm run preview-feeds` output.*

## What it does

| When this happens in Shopify | The pipeline |
|---|---|
| A price, title or photo changes | Re-renders that variant's creatives, usually within a minute; a large bulk edit spills over into the hourly runs |
| A product goes on sale | Shows the sale price on the creative, the old price as `was_price`, and a proper `sale_price` in both feeds |
| A variant sells out, loses its photo, or a product goes to draft | Pulls it from the feeds, so no budget goes to ads for things nobody can buy |
| It comes back in stock | Re-renders if needed and returns it to the feeds |
| Only the stock count, handle, SKU, barcode, description or category moves | Updates the feed row without re-rendering: no wasted render credits |
| A variant or product is deleted | Pulls it from the feeds |
| A webhook gets lost | The hourly job scans everything edited since its last completed scan, retries every earlier failure, and checks the live feed rows against Shopify (deletions, drafts, sell-outs, removed photos) |

## How it works

```mermaid
flowchart LR
    S[Shopify<br/>product webhook] --> Q[(Render queue)]
    C[Hourly cron] --> Q
    Q --> R[renderVariant]
    R -->|only if something visible changed| P[Placid<br/>3 templates: 4:5, 1:1, 9:16]
    P --> CL[Cloudinary<br/>new URLs per generation]
    CL --> M[(Supabase<br/>rendered_ads)]
    R -->|stock, status, feed fields| M
    M --> MF["meta-catalog.csv<br/>branded creatives"]
    M --> GF["google-merchant.tsv<br/>clean photos"]
    MF --> META[Meta catalog ads]
    GF --> GMC[Google Shopping]
```

## The decisions that matter

- **Two feeds, two kinds of image.** Meta rewards a scroll-stopping creative. Google Shopping rejects product images with promotional overlays (price badges, logos, text), so its feed always uses the clean Shopify photo. One manifest table feeds both.
- **Three sizes per product.** 4:5 is Meta's `image_link` for feed placements; 1:1 and 9:16 go in `additional_image_link`, so Stories and Reels get a full-screen creative instead of a letterboxed square.
- **Pay for each render once.** Every trigger (webhook, hourly job, manual) only queues work, and the webhook answers Shopify straight away, so a slow bulk edit can't time out and trigger a retry. Retried deliveries are recognised by their id. Each queued request has a revision issued by Postgres, and a worker must lock that exact queue row and take the variant's claim in one transaction before rendering, so a request is rendered once even when two workers read the same queue. The claim outlives any run, so it is never taken over from a worker that is still going, and only its owner can write the result, finish the request or release it. A request is removed from the queue only once its render reached a result (written, refused, or a failure recorded for retry); if Shopify or the database errors first, it stays queued. A finished render consumes its request in the same transaction that records it, so a crash right after publishing can't buy it again. The one gap left: a crash after paying for the images but before recording them repeats that single render. Work that doesn't fit in one run stays queued for the next, and the hourly scan saves its place after every product.
- **A removal always wins.** Every write to a product's feed rows (publish, archive, feed-field refresh) and every recorded deletion or status change takes the same per-product lock in Postgres, so they run one after the other, even for a product with no row yet. A render that started before a delete either lands first and is then archived, or waits and is refused.
- **Render only what changed.** A hash of what appears on the creative (title, option, prices, currency, photo, template ids) decides whether to render. Stock and other feed-only changes never cost a render; swapping a template re-renders everything.
- **A removal always wins.** Postgres keeps what Shopify last said about each product (deleted, draft, or which variants are in stock with a photo). A render that started before a removal can't publish over it: the final write checks that snapshot in the same transaction. Snapshots are ordered by when each Shopify read began, so a slow read from before a delete can't arrive late and bring the product back.
- **All three sizes or none.** Each render is uploaded under new URLs, and the feed row switches all three in one write once every size exists. If any size fails, the previous creatives stay live and the row is flagged for retry until a render actually publishes (a forced template refresh included), and a feed never mixes old and new sizes.
- **Sales shown correctly.** Both platforms want the regular price in `price` and the discount in `sale_price`. Get it backwards and the strike-through price never shows.
- **Google-ready identifiers.** Offer ids use Shopify's own Google channel format (`shopify_US_<product>_<variant>`), barcodes are validated as GTINs (length and check digit), the SKU becomes the MPN when there is no valid barcode, and `identifier_exists=no` is sent only when there is neither.
- **Any currency.** Creatives print the price with the store currency's symbol, matching the feeds.
- **Whole catalogs.** Products, variants (up to Shopify's 2,048 per product) and feed rows are all read page by page. Product scans save their position after every page, so a scan bigger than one run resumes instead of starting over, and long id lists go to Postgres in the request body, never the URL.
- **Safe by default.** Webhooks are verified with HMAC and the bearer secret on cron and admin endpoints is compared in constant time; the tables are closed to everyone but the server.

## See the feeds without any accounts

```bash
npm install
npm run preview-feeds   # builds both feeds from sample/manifest.json
```

Output: [`sample/meta-catalog.csv`](sample/meta-catalog.csv) and [`sample/google-merchant.tsv`](sample/google-merchant.tsv), from four sample products covering a multi-variant product, a sale, a missing barcode and a product without a category.

## Run it for a store

See [docs/SETUP.md](docs/SETUP.md): database, Shopify app, the Placid layer contract, deploy, and connecting both feeds.

## Code map

| Path | What |
|---|---|
| `lib/plan.ts` | The decision for each variant (render, archive, refresh feed fields or do nothing) and the manifest reconcile |
| `lib/render.ts` | Runs the plan for the claim owner: Placid → Cloudinary → one checked manifest write |
| `lib/queue.ts`, `lib/run-item.ts`, `lib/sync.ts` | Taking and finishing queued revisions (and when a revision is consumed); product snapshots, resumable scans and the manifest reconcile |
| `supabase/migrations/002_queue_and_retries.sql` | The race-sensitive steps as Postgres functions: queue revisions, claims, checked writes, product snapshots |
| `lib/feeds.ts` | Builds the Meta CSV and the Google TSV rows |
| `lib/templates.ts` | The template registry, layer contract and render hash |
| `app/api/webhook/shopify` | Product update and delete webhooks |
| `app/api/cron/refresh` | The hourly safety net |
| `app/meta-catalog.csv`, `app/google-merchant.tsv` | The two live feeds |

## Tests

```bash
npm test        # plan and reconcile rules, render hash, layers, both feeds, GTINs, CSV/TSV escaping (no network)
npm run typecheck
```

## License

[MIT](LICENSE)
