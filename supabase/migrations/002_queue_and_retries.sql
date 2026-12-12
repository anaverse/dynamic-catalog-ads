-- Make every trigger safe to repeat, keep the last good creatives live while a re-render
-- retries, and make sure a slow render can never undo a removal.
--
--  webhook_events     one row per Shopify delivery id: a retried delivery is acknowledged, not re-processed
--  render_queue       variants waiting for a render decision, each with a database-issued revision
--  render_claims      one owner per variant at a time; every write and release checks the owner
--  product_snapshots  what Shopify last said about a product: which variants may be in the feeds
--  sync_state         small key/value store: discovery and reconcile cursors
--
-- The functions at the bottom are the only way the app changes the queue, claims, snapshots
-- and feed rows, so each race-sensitive step is one transaction. Two locks order everything:
--   the queue row      take_render and finish_render lock it first, then the claim
--   the product lock   every write to a product's feed rows or snapshot takes
--                      lock_product(product_id) first, so a publish and a removal of the same
--                      product run one after the other, even before the product has any row

create table if not exists webhook_events (
  id           text primary key,                -- X-Shopify-Webhook-Id
  topic        text not null,
  received_at  timestamptz not null default now()
);

create sequence if not exists render_queue_revision;

create table if not exists render_queue (
  variant_id   bigint primary key,
  force        boolean not null default false,
  revision     bigint not null default nextval('render_queue_revision'),
  enqueued_at  timestamptz not null default now()
);
create index if not exists render_queue_revision_idx on render_queue (revision);

create table if not exists render_claims (
  variant_id     bigint primary key,
  owner          uuid not null,
  revision       bigint not null,                  -- the queue revision this claim was taken for
  claimed_at     timestamptz not null,
  claimed_until  timestamptz not null
);

create table if not exists product_snapshots (
  product_id    bigint primary key,
  status        text not null,                     -- ACTIVE | DRAFT | ARCHIVED | DELETED
  eligible      bigint[] not null default '{}',    -- variants allowed in the feeds: in stock, with a photo
  observed_at   timestamptz not null,              -- when the app asked Shopify (or received the delete)
  seen_at       timestamptz not null default now() -- when Postgres recorded it
);

create table if not exists sync_state (
  key    text primary key,
  value  text not null
);

-- A failed re-render no longer replaces an active row: the old generation keeps serving and
-- these columns track the retry. status = 'failed' now only means "never rendered successfully".
alter table rendered_ads add column if not exists needs_retry boolean not null default false;
alter table rendered_ads add column if not exists retry_attempts integer not null default 0;
create index if not exists rendered_ads_retry_idx on rendered_ads (variant_id) where needs_retry or status = 'failed';

alter table webhook_events enable row level security;
alter table render_queue enable row level security;
alter table render_claims enable row level security;
alter table product_snapshots enable row level security;
alter table sync_state enable row level security;

-- Queue variants. Re-queueing issues a new revision, so a worker holding the old revision
-- can't consume the newer request. force is only ever raised, never lowered.
create or replace function enqueue_renders(p_variants bigint[], p_force boolean)
returns void language sql as $$
  insert into render_queue (variant_id, force)
  select distinct unnest(p_variants), p_force
  on conflict (variant_id) do update
    set force = render_queue.force or excluded.force,
        revision = excluded.revision,
        enqueued_at = now();
$$;

-- One serialization point per product, held until the calling transaction ends. An advisory
-- lock needs no row, so it also covers a product that has no feed row or snapshot yet.
create or replace function lock_product(p_product bigint)
returns void language sql as $$
  select pg_advisory_xact_lock(hashtextextended('product:' || p_product::text, 0));
$$;

-- Take one queued revision for rendering, in one transaction: lock that exact queue row (a row
-- another transaction is taking or finishing is skipped, not waited on), then acquire the
-- variant's claim. Returns an owner token and the revision's force flag, or no row when the
-- revision was already consumed or re-queued, or another live owner holds the variant.
-- An expired claim belongs to a dead worker (the lease outlives any route) and is taken over.
create or replace function take_render(p_variant bigint, p_revision bigint, p_lease_seconds integer)
returns table (owner uuid, force boolean) language plpgsql as $$
declare
  token uuid := gen_random_uuid();
  f boolean;
  won uuid;
begin
  select q.force into f from render_queue q
  where q.variant_id = p_variant and q.revision = p_revision
  for update skip locked;
  if not found then return; end if;

  insert into render_claims as c (variant_id, owner, revision, claimed_at, claimed_until)
  values (p_variant, token, p_revision, now(), now() + make_interval(secs => p_lease_seconds))
  on conflict (variant_id) do update
    set owner = excluded.owner, revision = excluded.revision,
        claimed_at = excluded.claimed_at, claimed_until = excluded.claimed_until
    where c.claimed_until < now()
  returning c.owner into won;
  if won is null then return; end if;

  owner := won; force := f;
  return next;
end $$;

-- True when p_owner holds a live claim on the variant. Locks the claim row, so the claim
-- can't change hands until the caller's transaction ends.
create or replace function owns_claim(p_variant bigint, p_owner uuid)
returns boolean language plpgsql as $$
declare
  c render_claims;
begin
  select * into c from render_claims where variant_id = p_variant for update;
  return found and c.owner = p_owner and c.claimed_until >= now();
end $$;

-- Write a full feed row on behalf of a claim owner. Refused when:
--   'lost-claim'  the claim expired and someone else owns the variant now
--   'removed'     after this claim started, the product was deleted, left ACTIVE, or the
--                 variant stopped being eligible; a render that started earlier can't undo that
-- The product lock makes the snapshot check and the write one step against apply_product_state:
-- a removal either lands first (and is seen here) or waits and archives the row written here.
-- A successful write also consumes the queue revision the claim was taken for, in the same
-- transaction: once the paid creatives are recorded, a crash before finish_render can't leave
-- that revision queued for a second purchase.
create or replace function write_manifest(p_owner uuid, p_row jsonb)
returns text language plpgsql as $$
declare
  r rendered_ads;
  c render_claims;
  s product_snapshots;
  rev bigint;
begin
  r := jsonb_populate_record(null::rendered_ads, p_row);
  -- Queue row before claim, the same lock order as take_render and finish_render.
  select k.revision into rev from render_claims k where k.variant_id = r.variant_id and k.owner = p_owner;
  if rev is not null then
    perform 1 from render_queue where variant_id = r.variant_id and revision = rev for update;
  end if;
  if not owns_claim(r.variant_id, p_owner) then return 'lost-claim'; end if;
  select * into c from render_claims where variant_id = r.variant_id;
  perform lock_product(r.product_id);

  select * into s from product_snapshots where product_id = r.product_id;
  if found and s.seen_at > c.claimed_at and r.status = 'active'
     and (s.status <> 'ACTIVE' or not (r.variant_id = any (s.eligible))) then
    return 'removed';
  end if;

  insert into rendered_ads (
    variant_id, product_id, sku, barcode, handle, title, variant_title, google_product_category,
    description, price_cents, compare_at_cents, currency, inventory_qty, source_image_url,
    render_input_hash, cloudinary_url, cloudinary_url_1x1, cloudinary_url_9x16, rendered_at,
    status, last_error, needs_retry, retry_attempts)
  values (
    r.variant_id, r.product_id, r.sku, r.barcode, r.handle, r.title, coalesce(r.variant_title, ''),
    r.google_product_category, r.description, r.price_cents, r.compare_at_cents, coalesce(r.currency, 'USD'),
    coalesce(r.inventory_qty, 0), r.source_image_url, r.render_input_hash, r.cloudinary_url,
    r.cloudinary_url_1x1, r.cloudinary_url_9x16, coalesce(r.rendered_at, now()),
    r.status, r.last_error, coalesce(r.needs_retry, false), coalesce(r.retry_attempts, 0))
  on conflict (variant_id) do update set
    product_id = excluded.product_id, sku = excluded.sku, barcode = excluded.barcode,
    handle = excluded.handle, title = excluded.title, variant_title = excluded.variant_title,
    google_product_category = excluded.google_product_category, description = excluded.description,
    price_cents = excluded.price_cents, compare_at_cents = excluded.compare_at_cents,
    currency = excluded.currency, inventory_qty = excluded.inventory_qty,
    source_image_url = excluded.source_image_url, render_input_hash = excluded.render_input_hash,
    cloudinary_url = excluded.cloudinary_url, cloudinary_url_1x1 = excluded.cloudinary_url_1x1,
    cloudinary_url_9x16 = excluded.cloudinary_url_9x16, rendered_at = excluded.rendered_at,
    status = excluded.status, last_error = excluded.last_error,
    needs_retry = excluded.needs_retry, retry_attempts = excluded.retry_attempts;
  delete from render_queue where variant_id = r.variant_id and revision = c.revision;
  return 'ok';
end $$;

-- Change some fields of an existing feed row on behalf of a claim owner, without touching its
-- creatives: archiving a variant the render found gone, or refreshing feed-only fields (stock,
-- handle, SKU…). It can't make a row active, so it can never put a removed variant back.
-- Returns 'ok', 'lost-claim', or 'missing' when the variant has no row.
create or replace function update_manifest(p_owner uuid, p_variant bigint, p_patch jsonb)
returns text language plpgsql as $$
declare
  cur rendered_ads;
  r rendered_ads;
begin
  if p_patch ? 'status' and p_patch->>'status' <> 'archived' then
    raise exception 'update_manifest can only archive, not change status to %', p_patch->>'status';
  end if;
  if not owns_claim(p_variant, p_owner) then return 'lost-claim'; end if;
  select * into cur from rendered_ads where variant_id = p_variant;
  if not found then return 'missing'; end if;
  perform lock_product(cur.product_id);
  select * into cur from rendered_ads where variant_id = p_variant for update;
  r := jsonb_populate_record(cur, p_patch - 'variant_id' - 'product_id' - 'rendered_at'
    - 'cloudinary_url' - 'cloudinary_url_1x1' - 'cloudinary_url_9x16' - 'render_input_hash');
  update rendered_ads set
    sku = r.sku, barcode = r.barcode, handle = r.handle, title = r.title, variant_title = r.variant_title,
    google_product_category = r.google_product_category, description = r.description,
    price_cents = r.price_cents, compare_at_cents = r.compare_at_cents, currency = r.currency,
    inventory_qty = r.inventory_qty, source_image_url = r.source_image_url,
    status = r.status, last_error = r.last_error, needs_retry = r.needs_retry, retry_attempts = r.retry_attempts
  where variant_id = p_variant;
  return 'ok';
end $$;

-- Finish a take. Only the claim's owner can finish it. With p_consume (the render reached a
-- durable result: written, refused, retry recorded or nothing to do) the exact revision taken
-- is consumed; a newer edit queued meanwhile has a new revision and stays. Without it (the
-- worker hit an error before recording anything) the revision stays queued for the next drain.
-- Locks the queue row before the claim, the same order as take_render, so the two can't deadlock.
create or replace function finish_render(p_variant bigint, p_owner uuid, p_revision bigint, p_consume boolean)
returns boolean language plpgsql as $$
begin
  perform 1 from render_queue where variant_id = p_variant and revision = p_revision for update;
  if not owns_claim(p_variant, p_owner) then return false; end if;
  if p_consume then
    delete from render_queue where variant_id = p_variant and revision = p_revision;
  end if;
  delete from render_claims where variant_id = p_variant and owner = p_owner;
  return true;
end $$;

-- Record what Shopify says about a product and archive its feed rows that are no longer
-- eligible, under the product lock (see write_manifest). Queueing the eligible variants is the
-- caller's next step: doing it here would take queue locks while holding the product lock.
-- Ids travel in the request body, not the URL, so a product with 2,000 variants is one call.
-- Observations land in the order they were made, not the order they arrive: a read that began
-- before the stored one is ignored, so a slow read from before a delete can't bring the product
-- back. A tie never replaces a deletion. Returns the rows archived, or -1 for a stale observation.
create or replace function apply_product_state(p_product bigint, p_status text, p_eligible bigint[], p_observed_at timestamptz)
returns integer language plpgsql as $$
declare
  archived integer;
  cur product_snapshots;
begin
  perform lock_product(p_product);
  select * into cur from product_snapshots where product_id = p_product;
  if found and (p_observed_at < cur.observed_at
                or (p_observed_at = cur.observed_at and cur.status = 'DELETED' and p_status <> 'DELETED')) then
    return -1;
  end if;
  insert into product_snapshots (product_id, status, eligible, observed_at, seen_at)
  values (p_product, p_status, coalesce(p_eligible, '{}'), p_observed_at, clock_timestamp())
  on conflict (product_id) do update
    set status = excluded.status, eligible = excluded.eligible,
        observed_at = excluded.observed_at, seen_at = excluded.seen_at;

  update rendered_ads set status = 'archived', needs_retry = false, last_error = null
  where product_id = p_product and status <> 'archived'
    and (p_status <> 'ACTIVE' or not (variant_id = any (coalesce(p_eligible, '{}'))));
  get diagnostics archived = row_count;
  return archived;
end $$;

-- Only the server's service role may call these. New functions are executable by PUBLIC
-- by default, so revoke that and grant the service role explicitly.
revoke execute on function enqueue_renders(bigint[], boolean) from public, anon, authenticated;
revoke execute on function lock_product(bigint) from public, anon, authenticated;
revoke execute on function take_render(bigint, bigint, integer) from public, anon, authenticated;
revoke execute on function owns_claim(bigint, uuid) from public, anon, authenticated;
revoke execute on function write_manifest(uuid, jsonb) from public, anon, authenticated;
revoke execute on function update_manifest(uuid, bigint, jsonb) from public, anon, authenticated;
revoke execute on function finish_render(bigint, uuid, bigint, boolean) from public, anon, authenticated;
revoke execute on function apply_product_state(bigint, text, bigint[], timestamptz) from public, anon, authenticated;
grant execute on function enqueue_renders(bigint[], boolean) to service_role;
grant execute on function lock_product(bigint) to service_role;
grant execute on function take_render(bigint, bigint, integer) to service_role;
grant execute on function owns_claim(bigint, uuid) to service_role;
grant execute on function write_manifest(uuid, jsonb) to service_role;
grant execute on function update_manifest(uuid, bigint, jsonb) to service_role;
grant execute on function finish_render(bigint, uuid, bigint, boolean) to service_role;
grant execute on function apply_product_state(bigint, text, bigint[], timestamptz) to service_role;

-- Upgrade backfill: the render hash now includes the currency, so queue one forced re-render
-- of every live variant. The hourly job works through it (about five minutes of renders per run).
select enqueue_renders(array(select variant_id from rendered_ads where status = 'active'), true);
