# Setup

About an hour end to end. You need accounts on Shopify (admin), Placid, Cloudinary, Supabase and a host that runs Next.js with cron (Vercel works out of the box with `vercel.json`).

## 1. Database

Run both files in [`supabase/migrations/`](../supabase/migrations/) in order in the Supabase SQL editor. `001` creates `rendered_ads`, the feed manifest. `002` adds the render queue, webhook dedupe, render claims, product snapshots, retry tracking and the Postgres functions that tie them together. Row level security is on for every table, and the functions can only be called with the server's service-role key.

## 2. Shopify

Create a custom app (Settings → Apps → Develop apps) with the `read_products` and `read_inventory` Admin API scopes. Copy:

- the Admin API access token → `SHOPIFY_ADMIN_TOKEN`
- the API secret key → `SHOPIFY_WEBHOOK_SECRET` (Shopify signs webhooks with it; the app rejects anything unsigned)

## 3. Placid templates

Design one template per size: **1080×1350** (4:5), **1080×1080** (1:1) and **1080×1920** (9:16). Every template must expose these layers, with exactly these names:

| Layer | Type | Filled with |
|---|---|---|
| `title` | text | Product title |
| `variant` | text | Option label, e.g. "Large / Blue" (empty for single-variant products) |
| `price` | text | Current price with the store currency's symbol, e.g. "$19.99" or "€19.99" |
| `was_price` | text, optional | Regular price, shown only when the product is on sale |
| `img` | picture | Product photo |

Keep the layers separate: if the background, panel and photo are flattened into one image layer, the photo can't be swapped. Mask `img` to its slot.

Put the three template ids in `PLACID_TEMPLATE_4X5`, `PLACID_TEMPLATE_1X1` and `PLACID_TEMPLATE_9X16`. After deploying, check a template's layer names with `./scripts/admin.sh template <uuid>`.

## 4. Deploy

Copy [`.env.example`](../.env.example) into your host's environment variables and deploy. On Vercel, `vercel.json` schedules `/api/cron/refresh` every hour.

Then, from your machine:

```bash
export APP_URL=https://your-app.vercel.app CRON_SECRET=...
./scripts/admin.sh webhooks           # subscribe to product updates and deletes
./scripts/admin.sh render 1234567890  # render one variant and check the result
./scripts/admin.sh tag bestseller     # render a first batch by product tag
```

Every command exits non-zero on an HTTP error. A tag with more products than one run can list returns `"done": false`; run the same command again and it continues from where it stopped. Renders that don't fit in a run stay queued and are finished by the hourly runs; the response shows how many are `remaining`.

## 5. Connect the feeds

**Meta:** Commerce Manager → your catalog → Data sources → Data feed → scheduled feed URL `https://your-app/meta-catalog.csv`, hourly. Build an Advantage+ catalog ads campaign on that catalog.

**Google:** Merchant Center → Products → Feeds → add a primary feed → Scheduled fetch → `https://your-app/google-merchant.tsv`, daily. If the store also uses Shopify's own Google channel, use one or the other as the primary feed, not both: the ids match on purpose so the switch keeps product history.

## When things look wrong

| Symptom | Check |
|---|---|
| A creative looks wrong (bad crop, missing panel) | The template, not the pipeline. Fix layers in Placid, then `./scripts/admin.sh tag <tag>` to re-render. |
| A price in an ad is out of date | The ops page (`/`) shows re-renders that failed (their previous creatives stay live) and renders still queued; failures are retried every hour. Force one with `./scripts/admin.sh render <id>`. |
| Cloudinary storage keeps growing | Each re-render uploads a new generation and old ones are kept, because Meta may still be fetching them until its next feed refresh. Delete generations older than a day or two if storage matters. |
| Meta flags feed rows | Paste the feed URL into Meta's catalog debugger; it names the column per row. |
| Google disapproves images | Make sure nothing points Google at the rendered creatives: its feed must use `source_image_url`. |
| Pause everything | Remove the cron from `vercel.json` and delete the two webhooks in Shopify. Existing creatives keep serving at their URLs. |

**Upgrading from the first version:** run `002`. Because the currency now counts toward the render hash, the migration itself queues one forced re-render of every live variant. The hourly job works through the queue at roughly five minutes of rendering per run, so a large catalog takes a few hours; creatives keep serving meanwhile. Watch the queue length on the ops page (`/`).
