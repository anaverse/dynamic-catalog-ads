-- One row per Shopify variant: which creatives exist and what they were rendered from.
-- Source of truth for both the Meta and the Google feed.

create table if not exists rendered_ads (
  variant_id          bigint primary key,
  product_id          bigint not null,
  sku                 text,
  barcode             text,
  handle              text not null,
  title               text not null,
  variant_title       text not null default '',
  google_product_category text,                      -- Shopify product category
  description         text,
  price_cents         integer not null,
  compare_at_cents    integer,
  currency            text not null default 'USD',
  inventory_qty       integer not null default 0,
  source_image_url    text not null,                 -- clean photo, Google image_link
  render_input_hash   text not null,                 -- skip re-renders when nothing visible changed
  cloudinary_url      text not null,                 -- 4:5 creative, Meta image_link
  cloudinary_url_1x1  text,                          -- Meta additional_image_link
  cloudinary_url_9x16 text,                          -- Meta additional_image_link
  rendered_at         timestamptz not null default now(),
  status              text not null default 'active' check (status in ('active', 'archived', 'failed')),
  last_error          text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create index if not exists rendered_ads_status_idx on rendered_ads (status, rendered_at desc);
create index if not exists rendered_ads_product_idx on rendered_ads (product_id);

-- Only the service role (server) touches this table.
alter table rendered_ads enable row level security;

create or replace function rendered_ads_touch_updated_at() returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

drop trigger if exists rendered_ads_touch_updated_at on rendered_ads;
create trigger rendered_ads_touch_updated_at before update on rendered_ads
  for each row execute function rendered_ads_touch_updated_at();
