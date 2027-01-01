
-- ============================================================================
-- ForgeVyn Backend-Authoritative Monetization, Ad-Points, Founding Devs,
-- Payouts & Mod Support Migration Draft
-- FOR OPENCODE REVIEW ONLY — DO NOT RUN WITHOUT OWNER APPROVAL.
--
-- Ordering: strictly top-to-bottom, zero forward references.
-- Requires: existing schema.sql, developer-profiles.sql, moderation.sql
--             (profiles, developer_profiles, games, game_play_stats,
--              moderators, is_moderator(), payouts).
-- ============================================================================


-- ---------------------------------------------------------------------------
-- 1. GENERIC SECURITY, IMMUTABILITY & MFA (AAL2) HELPERS
-- ---------------------------------------------------------------------------
create or replace function public.prevent_row_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'Table %.% is append-only; % is not allowed.',
    tg_table_schema, tg_table_name, tg_op
    using errcode = '42501';
end;
$$;

revoke all on function public.prevent_row_mutation() from public, anon, authenticated;

create or replace function public.has_aal2()
returns boolean
language sql
stable
set search_path = public, pg_temp
as $$
  select coalesce(auth.jwt() ->> 'aal', '') = 'aal2';
$$;

revoke all on function public.has_aal2() from public;
grant execute on function public.has_aal2() to authenticated, service_role;

create or replace function public.is_moderator_aal2()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select auth.uid() is not null
     and public.is_moderator()
     and public.has_aal2();
$$;

revoke all on function public.is_moderator_aal2() from public;
grant execute on function public.is_moderator_aal2() to authenticated, service_role;

create or replace function public.require_moderator_aal2()
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or not public.is_moderator() then
    raise exception 'Moderator access required.' using errcode = '42501';
  end if;

  if not public.has_aal2() then
    raise exception 'MFA (aal2) verification is required for this action.' using errcode = '42501';
  end if;

  return v_uid;
end;
$$;

revoke all on function public.require_moderator_aal2() from public;
grant execute on function public.require_moderator_aal2() to authenticated, service_role;

create or replace function public.require_service_role()
returns void
language plpgsql
stable
set search_path = public, pg_temp
as $$
begin
  if coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role' then
    raise exception 'Server-side service_role access required.' using errcode = '42501';
  end if;
end;
$$;

revoke all on function public.require_service_role() from public, anon, authenticated;
grant execute on function public.require_service_role() to service_role;


-- ---------------------------------------------------------------------------
-- 2. DEVELOPER PROFILES: MONETIZATION FLAGS & FOUNDING DEVS (FIRST 100)
--    Must come BEFORE is_monetized_developer() and ad-pool views/RPCs.
-- ---------------------------------------------------------------------------
alter table public.developer_profiles
  add column if not exists is_monetized boolean not null default false,
  add column if not exists monetization_status text not null default 'pending',
  add column if not exists monetization_reviewed_at timestamptz,
  add column if not exists monetization_reviewed_by uuid references public.profiles (id) on delete set null,
  add column if not exists monetized_at timestamptz,
  add column if not exists monetized_by uuid references public.profiles (id) on delete set null,
  add column if not exists unmonetized_at timestamptz,
  add column if not exists unmonetized_by uuid references public.profiles (id) on delete set null,
  add column if not exists unmonetized_reason text not null default '',
  add column if not exists is_founding_dev boolean not null default false,
  add column if not exists founding_dev_number smallint,
  add column if not exists founding_granted_at timestamptz;

do $$
declare
  v_con record;
begin
  for v_con in
    select conname
      from pg_constraint
     where conrelid = 'public.developer_profiles'::regclass
       and contype = 'c'
       and (
         pg_get_constraintdef(oid) ilike '%monetization_status%'
         or conname in (
           'developer_profiles_unmonetized_reason_len',
           'developer_profiles_founding_number_range',
           'developer_profiles_founding_consistency'
         )
       )
  loop
    execute format('alter table public.developer_profiles drop constraint %I', v_con.conname);
  end loop;

  alter table public.developer_profiles
    add constraint developer_profiles_monetization_status_check
      check (monetization_status in ('pending', 'requested', 'approved', 'rejected', 'unmonetized')),
    add constraint developer_profiles_unmonetized_reason_len
      check (char_length(unmonetized_reason) <= 1000),
    add constraint developer_profiles_founding_number_range
      check (founding_dev_number is null or founding_dev_number between 1 and 100),
    add constraint developer_profiles_founding_consistency
      check (
        (is_founding_dev = false and founding_dev_number is null)
        or (is_founding_dev = true and founding_dev_number between 1 and 100)
      );
end;
$$;

create unique index if not exists developer_profiles_founding_number_unique
  on public.developer_profiles (founding_dev_number)
  where founding_dev_number is not null;

-- Keep is_monetized synchronized for any pre-existing approved rows.
update public.developer_profiles
   set is_monetized = true,
       monetized_at = coalesce(monetized_at, updated_at, now())
 where monetization_status = 'approved'
   and is_monetized = false;

-- Atomic, gap-free, deletion-safe registry for the first 100 Founding Devs.
-- No FK on developer_id so deleting an account never frees a consumed slot.
create table if not exists public.founding_dev_slots (
  slot_number  smallint primary key check (slot_number between 1 and 100),
  developer_id uuid not null unique,
  granted_at   timestamptz not null default now()
);

alter table public.founding_dev_slots enable row level security;
revoke all on public.founding_dev_slots from public, anon, authenticated;
grant select on public.founding_dev_slots to authenticated, service_role;

drop policy if exists "founding_dev_slots_mod_read" on public.founding_dev_slots;
create policy "founding_dev_slots_mod_read"
  on public.founding_dev_slots for select
  to authenticated
  using (public.is_moderator_aal2());

-- Protect all server-managed developer_profiles columns from browser edits.
create or replace function public.protect_developer_storage()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if coalesce(current_setting('forgevyn.internal', true), '') = 'on'
     or coalesce(current_setting('request.jwt.claim.role', true), '')
        not in ('anon', 'authenticated') then
    return new;
  end if;

  if tg_op = 'INSERT' then
    new.storage_used_bytes       := 0;
    new.storage_limit_bytes      := 5368709120;
    new.monetization_status      := 'pending';
    new.is_monetized             := false;
    new.monetization_reviewed_at := null;
    new.monetization_reviewed_by := null;
    new.monetized_at             := null;
    new.monetized_by             := null;
    new.unmonetized_at           := null;
    new.unmonetized_by           := null;
    new.unmonetized_reason       := '';
    new.is_founding_dev          := false;
    new.founding_dev_number      := null;
    new.founding_granted_at      := null;
  else
    new.storage_used_bytes       := old.storage_used_bytes;
    new.storage_limit_bytes      := old.storage_limit_bytes;
    new.created_at               := old.created_at;
    new.monetization_status      := old.monetization_status;
    new.is_monetized             := old.is_monetized;
    new.monetization_reviewed_at := old.monetization_reviewed_at;
    new.monetization_reviewed_by := old.monetization_reviewed_by;
    new.monetized_at             := old.monetized_at;
    new.monetized_by             := old.monetized_by;
    new.unmonetized_at           := old.unmonetized_at;
    new.unmonetized_by           := old.unmonetized_by;
    new.unmonetized_reason       := old.unmonetized_reason;
    new.is_founding_dev          := old.is_founding_dev;
    new.founding_dev_number      := old.founding_dev_number;
    new.founding_granted_at      := old.founding_granted_at;
  end if;

  return new;
end;
$$;

drop trigger if exists developer_profiles_protect on public.developer_profiles;
create trigger developer_profiles_protect
  before insert or update on public.developer_profiles
  for each row execute function public.protect_developer_storage();

-- Race-safe AFTER INSERT assignment of Founding Dev slots 1..100.
-- Runs after BEFORE INSERT protection so client/service inserts both stay consistent.
create or replace function public.assign_founding_dev_slot()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_slot smallint;
  v_prev_internal text := coalesce(current_setting('forgevyn.internal', true), '');
  v_now timestamptz := now();
begin
  perform pg_advisory_xact_lock(hashtext('forgevyn_founding_dev_assign'));

  -- If this developer already has a slot (e.g. re-registration edge case), reuse it.
  select slot_number, granted_at
    into v_slot, v_now
    from public.founding_dev_slots
   where developer_id = new.id;

  if v_slot is null then
    select coalesce(max(slot_number), 0)::smallint + 1
      into v_slot
      from public.founding_dev_slots;

    if v_slot > 100 then
      return new;
    end if;

    insert into public.founding_dev_slots (slot_number, developer_id, granted_at)
    values (v_slot, new.id, v_now);
  end if;

  perform set_config('forgevyn.internal', 'on', true);
  update public.developer_profiles
     set is_founding_dev = true,
         founding_dev_number = v_slot,
         founding_granted_at = v_now
   where id = new.id;
  perform set_config('forgevyn.internal', v_prev_internal, true);

  return new;
end;
$$;

revoke all on function public.assign_founding_dev_slot() from public, anon, authenticated;

drop trigger if exists developer_profiles_assign_founding on public.developer_profiles;
create trigger developer_profiles_assign_founding
  after insert on public.developer_profiles
  for each row execute function public.assign_founding_dev_slot();

-- Idempotent backfill for existing developers (earliest created_at first, capped at 100).
do $$
declare
  v_dev record;
  v_slot smallint;
begin
  perform pg_advisory_xact_lock(hashtext('forgevyn_founding_dev_assign'));

  for v_dev in
    select dp.id, dp.created_at
      from public.developer_profiles dp
     where not exists (
       select 1 from public.founding_dev_slots s where s.developer_id = dp.id
     )
     order by dp.created_at asc, dp.id asc
  loop
    select coalesce(max(slot_number), 0)::smallint + 1
      into v_slot
      from public.founding_dev_slots;

    exit when v_slot > 100;

    insert into public.founding_dev_slots (slot_number, developer_id, granted_at)
    values (v_slot, v_dev.id, v_dev.created_at);
  end loop;

  perform set_config('forgevyn.internal', 'on', true);
  update public.developer_profiles dp
     set is_founding_dev = true,
         founding_dev_number = s.slot_number,
         founding_granted_at = s.granted_at
    from public.founding_dev_slots s
   where dp.id = s.developer_id
     and (
       dp.is_founding_dev is distinct from true
       or dp.founding_dev_number is distinct from s.slot_number
     );
  perform set_config('forgevyn.internal', 'off', true);
end;
$$;

-- Now safe to define monetization & founding threshold helpers.
create or replace function public.is_monetized_developer(
  p_user_id uuid default auth.uid()
)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from public.developer_profiles dp
     where dp.id = p_user_id
       and dp.is_monetized = true
       and dp.monetization_status = 'approved'
  );
$$;

revoke all on function public.is_monetized_developer(uuid) from public;
grant execute on function public.is_monetized_developer(uuid) to authenticated, service_role;

-- Founding Devs qualify at 5,000 ads played; standard devs at 10,000 ads played.
create or replace function public.get_monetization_ad_threshold(
  p_user_id uuid default auth.uid()
)
returns integer
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when exists (
      select 1 from public.developer_profiles dp
       where dp.id = p_user_id
         and dp.is_founding_dev = true
    ) then 5000
    else 10000
  end;
$$;

revoke all on function public.get_monetization_ad_threshold(uuid) from public, anon;
grant execute on function public.get_monetization_ad_threshold(uuid) to authenticated, service_role;


-- ---------------------------------------------------------------------------
-- 3. APPEND-ONLY AD-POINT LEDGER & ANTI-SPOOFING
--    1 pt = 6-scroll feed card; 6 pts = in-game reward ad.
--    Server-only inserts via record_ad_point_event() (service_role).
-- ---------------------------------------------------------------------------
create table if not exists public.ad_point_events (
  id                  uuid primary key default gen_random_uuid(),
  idempotency_key     text not null check (char_length(trim(idempotency_key)) between 8 and 200),
  provider_tx_id      text check (provider_tx_id is null or char_length(trim(provider_tx_id)) between 4 and 200),
  event_type          text not null check (event_type in ('feed_card_6scroll', 'reward_ad')),
  points              smallint not null,
  -- Snapshot UUIDs (no cascading UPDATE/DELETE so ledger remains strictly immutable).
  viewer_id           uuid,
  session_id_hash     text not null default '' check (char_length(session_id_hash) <= 128),
  viewer_ip_hash      text not null default '' check (char_length(viewer_ip_hash) <= 128),
  country_code        char(2) check (country_code is null or country_code ~ '^[A-Z]{2}$'),
  game_id             uuid,
  creator_id          uuid,
  group_game_ids      uuid[] not null default '{}',
  verification_source text not null default 'server_session'
                      check (verification_source in ('server_session', 's2s_postback', 'manual_audit')),
  is_verified         boolean not null default false,
  metadata            jsonb not null default '{}'::jsonb,
  occurred_at         timestamptz not null default now(),
  recorded_at         timestamptz not null default now(),
  constraint ad_point_events_idempotency_unique unique (idempotency_key),
  constraint ad_point_events_fixed_points check (
    (event_type = 'feed_card_6scroll' and points = 1)
    or (event_type = 'reward_ad' and points = 6)
  ),
  constraint ad_point_events_shape check (
    (event_type = 'reward_ad' and game_id is not null and creator_id is not null and cardinality(group_game_ids) = 0)
    or (event_type = 'feed_card_6scroll' and game_id is null and creator_id is null and cardinality(group_game_ids) between 1 and 6)
  ),
  constraint ad_point_events_no_self_reward check (
    event_type <> 'reward_ad' or viewer_id is null or viewer_id <> creator_id
  )
);

create unique index if not exists ad_point_events_provider_tx_unique
  on public.ad_point_events (provider_tx_id)
  where provider_tx_id is not null;

create index if not exists ad_point_events_occurred_idx
  on public.ad_point_events (occurred_at desc);

create index if not exists ad_point_events_type_occurred_idx
  on public.ad_point_events (event_type, occurred_at desc);

create index if not exists ad_point_events_creator_occurred_idx
  on public.ad_point_events (creator_id, occurred_at desc)
  where creator_id is not null;

drop trigger if exists ad_point_events_immutable on public.ad_point_events;
create trigger ad_point_events_immutable
  before update or delete on public.ad_point_events
  for each row execute function public.prevent_row_mutation();

alter table public.ad_point_events enable row level security;
revoke all on public.ad_point_events from public, anon, authenticated;
grant select, insert on public.ad_point_events to service_role;
grant select on public.ad_point_events to authenticated;

drop policy if exists "ad_point_events_mod_read" on public.ad_point_events;
create policy "ad_point_events_mod_read"
  on public.ad_point_events for select
  to authenticated
  using (public.is_moderator_aal2());

create table if not exists public.ad_point_attributions (
  id                uuid primary key default gen_random_uuid(),
  event_id          uuid not null references public.ad_point_events (id) on delete restrict,
  event_type        text not null check (event_type in ('feed_card_6scroll', 'reward_ad')),
  game_id           uuid not null,
  creator_id        uuid not null,
  viewer_id         uuid,
  country_code      char(2) check (country_code is null or country_code ~ '^[A-Z]{2}$'),
  attributed_points numeric(12,6) not null check (attributed_points > 0),
  attribution_rule  text not null,
  occurred_at       timestamptz not null,
  created_at        timestamptz not null default now(),
  constraint ad_point_attributions_unique unique (event_id, game_id),
  constraint ad_point_attributions_no_self check (viewer_id is null or viewer_id <> creator_id)
);

create index if not exists ad_point_attributions_creator_time_idx
  on public.ad_point_attributions (creator_id, occurred_at desc);

create index if not exists ad_point_attributions_game_time_idx
  on public.ad_point_attributions (game_id, occurred_at desc);

create index if not exists ad_point_attributions_day_idx
  on public.ad_point_attributions (((occurred_at at time zone 'utc')::date), creator_id);

drop trigger if exists ad_point_attributions_immutable on public.ad_point_attributions;
create trigger ad_point_attributions_immutable
  before update or delete on public.ad_point_attributions
  for each row execute function public.prevent_row_mutation();

alter table public.ad_point_attributions enable row level security;
revoke all on public.ad_point_attributions from public, anon, authenticated;
grant select, insert on public.ad_point_attributions to service_role;
grant select on public.ad_point_attributions to authenticated;

drop policy if exists "ad_point_attr_creator_read_own" on public.ad_point_attributions;
create policy "ad_point_attr_creator_read_own"
  on public.ad_point_attributions for select
  to authenticated
  using (creator_id = auth.uid() or public.is_moderator_aal2());

create or replace function public.record_ad_point_event(
  p_idempotency_key     text,
  p_event_type          text,
  p_viewer_id           uuid default null,
  p_game_id             uuid default null,
  p_group_game_ids      uuid[] default null,
  p_country_code        text default null,
  p_session_id_hash     text default '',
  p_viewer_ip_hash      text default '',
  p_provider_tx_id      text default null,
  p_verification_source text default 'server_session',
  p_is_verified         boolean default false,
  p_occurred_at         timestamptz default now(),
  p_metadata            jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_key          text := nullif(trim(p_idempotency_key), '');
  v_tx           text := nullif(trim(p_provider_tx_id), '');
  v_country      text := upper(nullif(trim(p_country_code), ''));
  v_points       smallint;
  v_event_id     uuid;
  v_game         record;
  v_eligible_ids uuid[];
  v_eligible_cnt integer;
  v_each_pts     numeric(12,6);
  v_rem_pts      numeric(12,6);
  v_i            integer := 0;
  v_row          record;
begin
  perform public.require_service_role();

  if v_key is null or char_length(v_key) < 8 or char_length(v_key) > 200 then
    raise exception 'Invalid idempotency key.' using errcode = '22023';
  end if;

  if v_country is not null and v_country !~ '^[A-Z]{2}$' then
    v_country := null;
  end if;

  if p_event_type = 'feed_card_6scroll' then
    v_points := 1;
  elsif p_event_type = 'reward_ad' then
    v_points := 6;
  else
    raise exception 'Invalid ad event_type: %', p_event_type using errcode = '22023';
  end if;

  if p_event_type = 'reward_ad' then
    if p_game_id is null then
      return jsonb_build_object('recorded', false, 'status', 'missing_game');
    end if;

    select g.id, g.creator_id, g.status, g.is_banned
      into v_game
      from public.games g
     where g.id = p_game_id;

    if not found or v_game.status <> 'published' or v_game.is_banned then
      return jsonb_build_object('recorded', false, 'status', 'game_ineligible');
    end if;

    if p_viewer_id is not null and p_viewer_id = v_game.creator_id then
      return jsonb_build_object('recorded', false, 'status', 'excluded_self_play');
    end if;

    insert into public.ad_point_events (
      idempotency_key, provider_tx_id, event_type, points,
      viewer_id, session_id_hash, viewer_ip_hash, country_code,
      game_id, creator_id, verification_source, is_verified,
      metadata, occurred_at
    ) values (
      v_key, v_tx, p_event_type, v_points,
      p_viewer_id, left(coalesce(p_session_id_hash, ''), 128),
      left(coalesce(p_viewer_ip_hash, ''), 128), v_country,
      v_game.id, v_game.creator_id, p_verification_source, coalesce(p_is_verified, false),
      coalesce(p_metadata, '{}'::jsonb), coalesce(p_occurred_at, now())
    )
    on conflict do nothing
    returning id into v_event_id;

    if v_event_id is null then
      return jsonb_build_object('recorded', false, 'status', 'duplicate');
    end if;

    insert into public.ad_point_attributions (
      event_id, event_type, game_id, creator_id, viewer_id,
      country_code, attributed_points, attribution_rule, occurred_at
    ) values (
      v_event_id, p_event_type, v_game.id, v_game.creator_id, p_viewer_id,
      v_country, v_points::numeric(12,6), 'reward_ad_full_6pt', coalesce(p_occurred_at, now())
    );

    return jsonb_build_object(
      'recorded', true,
      'status', 'ok',
      'event_id', v_event_id,
      'points', v_points
    );
  end if;

  -- feed_card_6scroll (1 pt across up to 6 unique eligible published non-self games)
  select array_agg(g.id order by g.id)
    into v_eligible_ids
    from (
      select distinct gid
        from unnest(coalesce(p_group_game_ids, '{}'::uuid[])) as gid
       limit 6
    ) d
    join public.games g on g.id = d.gid
   where g.status = 'published'
     and not g.is_banned
     and (p_viewer_id is null or g.creator_id <> p_viewer_id);

  v_eligible_cnt := coalesce(cardinality(v_eligible_ids), 0);
  if v_eligible_cnt = 0 then
    return jsonb_build_object('recorded', false, 'status', 'excluded_no_eligible_games');
  end if;

  insert into public.ad_point_events (
    idempotency_key, provider_tx_id, event_type, points,
    viewer_id, session_id_hash, viewer_ip_hash, country_code,
    group_game_ids, verification_source, is_verified,
    metadata, occurred_at
  ) values (
    v_key, v_tx, p_event_type, v_points,
    p_viewer_id, left(coalesce(p_session_id_hash, ''), 128),
    left(coalesce(p_viewer_ip_hash, ''), 128), v_country,
    v_eligible_ids, p_verification_source, coalesce(p_is_verified, false),
    coalesce(p_metadata, '{}'::jsonb), coalesce(p_occurred_at, now())
  )
  on conflict do nothing
  returning id into v_event_id;

  if v_event_id is null then
    return jsonb_build_object('recorded', false, 'status', 'duplicate');
  end if;

  v_each_pts := trunc(v_points::numeric / v_eligible_cnt, 6);
  v_rem_pts  := v_points::numeric - (v_each_pts * (v_eligible_cnt - 1));

  for v_row in
    select g.id as game_id, g.creator_id
      from unnest(v_eligible_ids) gid
      join public.games g on g.id = gid
     order by g.id
  loop
    v_i := v_i + 1;
    insert into public.ad_point_attributions (
      event_id, event_type, game_id, creator_id, viewer_id,
      country_code, attributed_points, attribution_rule, occurred_at
    ) values (
      v_event_id, p_event_type, v_row.game_id, v_row.creator_id, p_viewer_id,
      v_country,
      case when v_i = v_eligible_cnt then v_rem_pts else v_each_pts end,
      'feed_6scroll_equal_split_v1',
      coalesce(p_occurred_at, now())
    );
  end loop;

  return jsonb_build_object(
    'recorded', true,
    'status', 'ok',
    'event_id', v_event_id,
    'points', v_points,
    'eligible_games', v_eligible_cnt
  );
end;
$$;

revoke all on function public.record_ad_point_event(
  text, text, uuid, uuid, uuid[], text, text, text, text, text, boolean, timestamptz, jsonb
) from public, anon, authenticated;
grant execute on function public.record_ad_point_event(
  text, text, uuid, uuid, uuid[], text, text, text, text, text, boolean, timestamptz, jsonb
) to service_role;

-- Close legacy client-spoofable ad write paths (app already removed callers in 521f169).
drop policy if exists "impressions_creator_insert_own" on public.ad_impressions;
revoke insert on public.ad_impressions from anon, authenticated;
revoke execute on function public.record_feed_ad_event(text, uuid[]) from anon, authenticated;
revoke execute on function public.record_ad_hook_event(uuid, text) from anon, authenticated;
revoke execute on function public.settle_ad_revenue() from anon, authenticated;


-- ---------------------------------------------------------------------------
-- 4. 35% PLATFORM / 65% DEV POOL (PRE-TAX — TAXES APPLIED AT PAYOUT TIME)
-- ---------------------------------------------------------------------------
create table if not exists public.ad_revenue_periods (
  id                      uuid primary key default gen_random_uuid(),
  period_type             text not null check (period_type in ('daily', 'monthly')),
  period_start            date not null,
  period_end              date not null,
  currency                text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  gross_revenue           numeric(14,4) not null default 0 check (gross_revenue >= 0),
  network_fees            numeric(14,4) not null default 0 check (network_fees >= 0),
  chargebacks_adjustments numeric(14,4) not null default 0 check (chargebacks_adjustments >= 0),
  -- Pre-tax net ad revenue (taxes are NOT deducted here; handled at payout settlement).
  net_ad_revenue          numeric(14,4) generated always as (
                            greatest(gross_revenue - network_fees - chargebacks_adjustments, 0)
                          ) stored,
  platform_share_35       numeric(14,4) generated always as (
                            round(greatest(gross_revenue - network_fees - chargebacks_adjustments, 0) * 0.35, 4)
                          ) stored,
  -- Remainder avoids 0.0001 rounding drift so platform_share_35 + dev_pool_65 = net_ad_revenue.
  dev_pool_65             numeric(14,4) generated always as (
                            greatest(gross_revenue - network_fees - chargebacks_adjustments, 0)
                            - round(greatest(gross_revenue - network_fees - chargebacks_adjustments, 0) * 0.35, 4)
                          ) stored,
  total_eligible_points   numeric(18,6),
  point_value_usd         numeric(18,8),
  status                  text not null default 'draft' check (status in ('draft', 'reviewed', 'finalized')),
  source_reference        text not null default '' check (char_length(source_reference) <= 500),
  notes                   text not null default '' check (char_length(notes) <= 2000),
  created_by              uuid references public.profiles (id) on delete set null,
  finalized_by            uuid references public.profiles (id) on delete set null,
  finalized_at            timestamptz,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  constraint ad_revenue_periods_unique unique (period_type, period_start, currency),
  constraint ad_revenue_periods_dates check (period_end >= period_start)
);

create or replace function public.protect_finalized_revenue_period()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if old.status = 'finalized' then
    raise exception 'Finalized revenue period % cannot be modified or deleted.', old.id
      using errcode = '42501';
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;

  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists ad_revenue_periods_protect on public.ad_revenue_periods;
create trigger ad_revenue_periods_protect
  before update or delete on public.ad_revenue_periods
  for each row execute function public.protect_finalized_revenue_period();

alter table public.ad_revenue_periods enable row level security;
revoke all on public.ad_revenue_periods from public, anon, authenticated;
grant select, insert, update on public.ad_revenue_periods to service_role;
grant select on public.ad_revenue_periods to authenticated;

drop policy if exists "ad_revenue_periods_mod_read" on public.ad_revenue_periods;
create policy "ad_revenue_periods_mod_read"
  on public.ad_revenue_periods for select
  to authenticated
  using (public.is_moderator_aal2());

create or replace view public.ad_point_daily_creator_summary
with (security_invoker = true)
as
select
  (a.occurred_at at time zone 'utc')::date as period_date,
  a.creator_id,
  coalesce(dp.is_founding_dev, false) as is_founding_dev,
  coalesce(dp.is_monetized and dp.monetization_status = 'approved', false) as is_monetized_now,
  count(distinct a.event_id) as ads_played,
  count(distinct a.event_id) filter (where a.event_type = 'feed_card_6scroll') as feed_ads_played,
  count(distinct a.event_id) filter (where a.event_type = 'reward_ad') as reward_ads_played,
  sum(a.attributed_points) as total_points,
  rp.gross_revenue,
  rp.network_fees,
  rp.chargebacks_adjustments,
  rp.net_ad_revenue,
  rp.platform_share_35,
  rp.dev_pool_65,
  rp.status as revenue_period_status
from public.ad_point_attributions a
join public.ad_point_events e
  on e.id = a.event_id
 and e.is_verified = true
left join public.developer_profiles dp on dp.id = a.creator_id
left join public.ad_revenue_periods rp
  on rp.period_type = 'daily'
 and rp.period_start = (a.occurred_at at time zone 'utc')::date
 and rp.currency = 'USD'
group by
  (a.occurred_at at time zone 'utc')::date,
  a.creator_id,
  dp.is_founding_dev,
  dp.is_monetized,
  dp.monetization_status,
  rp.gross_revenue,
  rp.network_fees,
  rp.chargebacks_adjustments,
  rp.net_ad_revenue,
  rp.platform_share_35,
  rp.dev_pool_65,
  rp.status;

create or replace view public.ad_point_monthly_creator_summary
with (security_invoker = true)
as
select
  date_trunc('month', a.occurred_at at time zone 'utc')::date as period_month,
  a.creator_id,
  coalesce(dp.is_founding_dev, false) as is_founding_dev,
  coalesce(dp.is_monetized and dp.monetization_status = 'approved', false) as is_monetized_now,
  count(distinct a.event_id) as ads_played,
  count(distinct a.event_id) filter (where a.event_type = 'feed_card_6scroll') as feed_ads_played,
  count(distinct a.event_id) filter (where a.event_type = 'reward_ad') as reward_ads_played,
  sum(a.attributed_points) as total_points,
  rp.gross_revenue,
  rp.network_fees,
  rp.chargebacks_adjustments,
  rp.net_ad_revenue,
  rp.platform_share_35,
  rp.dev_pool_65,
  rp.status as revenue_period_status
from public.ad_point_attributions a
join public.ad_point_events e
  on e.id = a.event_id
 and e.is_verified = true
left join public.developer_profiles dp on dp.id = a.creator_id
left join public.ad_revenue_periods rp
  on rp.period_type = 'monthly'
 and rp.period_start = date_trunc('month', a.occurred_at at time zone 'utc')::date
 and rp.currency = 'USD'
group by
  date_trunc('month', a.occurred_at at time zone 'utc')::date,
  a.creator_id,
  dp.is_founding_dev,
  dp.is_monetized,
  dp.monetization_status,
  rp.gross_revenue,
  rp.network_fees,
  rp.chargebacks_adjustments,
  rp.net_ad_revenue,
  rp.platform_share_35,
  rp.dev_pool_65,
  rp.status;

revoke all on public.ad_point_daily_creator_summary from public, anon, authenticated;
revoke all on public.ad_point_monthly_creator_summary from public, anon, authenticated;
grant select on public.ad_point_daily_creator_summary to service_role, authenticated;
grant select on public.ad_point_monthly_creator_summary to service_role, authenticated;

-- Read-only pre-tax 35/65 share calculation RPC.
-- Unmonetized creators always see $0 estimated_dev_share.
create or replace function public.calculate_ad_pool_shares(
  p_period_type text,
  p_period_start date,
  p_currency text default 'USD'
)
returns table (
  period_type text,
  period_start date,
  period_end date,
  currency text,
  gross_revenue numeric(14,4),
  network_fees numeric(14,4),
  chargebacks_adjustments numeric(14,4),
  net_ad_revenue numeric(14,4),
  platform_share_35 numeric(14,4),
  dev_pool_65 numeric(14,4),
  total_eligible_points numeric(18,6),
  creator_id uuid,
  is_founding_dev boolean,
  is_monetized boolean,
  ads_played bigint,
  creator_points numeric(18,6),
  pool_share_ratio numeric(12,8),
  estimated_dev_share_pre_tax numeric(14,4),
  revenue_period_status text
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_is_mod boolean := public.is_moderator_aal2();
  v_is_srv boolean := coalesce(current_setting('request.jwt.claim.role', true), '') = 'service_role';
  v_rp public.ad_revenue_periods%rowtype;
  v_start_ts timestamptz;
  v_end_ts timestamptz;
  v_total_eligible numeric(18,6);
begin
  if v_uid is null and not v_is_srv then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;

  if p_period_type not in ('daily', 'monthly') then
    raise exception 'period_type must be daily or monthly.' using errcode = '22023';
  end if;

  select * into v_rp
    from public.ad_revenue_periods rp
   where rp.period_type = p_period_type
     and rp.period_start = p_period_start
     and rp.currency = upper(p_currency);

  if p_period_type = 'daily' then
    v_start_ts := p_period_start::timestamp at time zone 'utc';
    v_end_ts   := (p_period_start + 1)::timestamp at time zone 'utc';
  else
    v_start_ts := date_trunc('month', p_period_start::timestamp) at time zone 'utc';
    v_end_ts   := (date_trunc('month', p_period_start::timestamp) + interval '1 month') at time zone 'utc';
  end if;

  select coalesce(sum(a.attributed_points), 0)
    into v_total_eligible
    from public.ad_point_attributions a
    join public.ad_point_events e
      on e.id = a.event_id
     and e.is_verified = true
    join public.developer_profiles dp
      on dp.id = a.creator_id
     and dp.is_monetized = true
     and dp.monetization_status = 'approved'
   where a.occurred_at >= v_start_ts
     and a.occurred_at < v_end_ts;

  return query
  with agg as (
    select
      a.creator_id,
      coalesce(dp.is_founding_dev, false) as is_founding,
      coalesce(dp.is_monetized and dp.monetization_status = 'approved', false) as is_monetized,
      count(distinct a.event_id) as ads_cnt,
      sum(a.attributed_points)::numeric(18,6) as pts
    from public.ad_point_attributions a
    join public.ad_point_events e
      on e.id = a.event_id
     and e.is_verified = true
    left join public.developer_profiles dp on dp.id = a.creator_id
    where a.occurred_at >= v_start_ts
      and a.occurred_at < v_end_ts
      and (v_is_mod or v_is_srv or a.creator_id = v_uid)
    group by a.creator_id, dp.is_founding_dev, dp.is_monetized, dp.monetization_status
  )
  select
    p_period_type,
    (v_start_ts at time zone 'utc')::date,
    ((v_end_ts - interval '1 second') at time zone 'utc')::date,
    upper(p_currency),
    coalesce(v_rp.gross_revenue, 0)::numeric(14,4),
    coalesce(v_rp.network_fees, 0)::numeric(14,4),
    coalesce(v_rp.chargebacks_adjustments, 0)::numeric(14,4),
    coalesce(v_rp.net_ad_revenue, 0)::numeric(14,4),
    coalesce(v_rp.platform_share_35, 0)::numeric(14,4),
    coalesce(v_rp.dev_pool_65, 0)::numeric(14,4),
    v_total_eligible,
    agg.creator_id,
    agg.is_founding,
    agg.is_monetized,
    agg.ads_cnt,
    agg.pts,
    case
      when agg.is_monetized and v_total_eligible > 0
        then round(agg.pts / v_total_eligible, 8)
      else 0::numeric(12,8)
    end,
    case
      when agg.is_monetized and v_total_eligible > 0 and v_rp.id is not null
        then round(v_rp.dev_pool_65 * (agg.pts / v_total_eligible), 4)
      else 0::numeric(14,4)
    end,
    coalesce(v_rp.status, 'no_revenue_entry')
  from agg
  order by agg.pts desc;
end;
$$;

revoke all on function public.calculate_ad_pool_shares(text, date, text) from public, anon;
grant execute on function public.calculate_ad_pool_shares(text, date, text) to authenticated, service_role;


-- ---------------------------------------------------------------------------
-- 5. MONETIZATION AUDIT, APPLICATIONS, PAYOUTS ($50 MIN + TAX AT PAYOUT) &
--    PRIVATE `payout-receipts` STORAGE BUCKET
-- ---------------------------------------------------------------------------
create table if not exists public.monetization_audit_log (
  id                uuid primary key default gen_random_uuid(),
  actor_id          uuid,
  actor_aal         text,
  target_creator_id uuid not null,
  action            text not null check (action in (
                      'application_submitted',
                      'application_approved',
                      'application_rejected',
                      'unmonetized',
                      'remonetized',
                      'payout_requested',
                      'payout_status_changed',
                      'payout_receipt_attached',
                      'revenue_period_finalized'
                    )),
  entity_type       text not null check (entity_type in ('developer_profile', 'monetization_application', 'payout', 'revenue_period')),
  entity_id         uuid,
  previous_state    jsonb,
  new_state         jsonb,
  reason            text not null default '' check (char_length(reason) <= 2000),
  created_at        timestamptz not null default now()
);

create index if not exists monetization_audit_creator_idx
  on public.monetization_audit_log (target_creator_id, created_at desc);

drop trigger if exists monetization_audit_log_immutable on public.monetization_audit_log;
create trigger monetization_audit_log_immutable
  before update or delete on public.monetization_audit_log
  for each row execute function public.prevent_row_mutation();

alter table public.monetization_audit_log enable row level security;
revoke all on public.monetization_audit_log from public, anon, authenticated;
grant select on public.monetization_audit_log to authenticated;
grant select, insert on public.monetization_audit_log to service_role;

drop policy if exists "monetization_audit_mod_read" on public.monetization_audit_log;
create policy "monetization_audit_mod_read"
  on public.monetization_audit_log for select
  to authenticated
  using (public.is_moderator_aal2());

create table if not exists public.monetization_applications (
  id                       uuid primary key default gen_random_uuid(),
  creator_id               uuid not null references public.developer_profiles (id) on delete cascade,
  status                   text not null default 'pending'
                           check (status in ('pending', 'under_review', 'approved', 'rejected', 'withdrawn', 'revoked')),
  is_founding_snapshot     boolean not null default false,
  ads_threshold_snapshot   integer not null check (ads_threshold_snapshot in (5000, 10000)),
  feed_ads_snapshot        bigint not null default 0 check (feed_ads_snapshot >= 0),
  reward_ads_snapshot      bigint not null default 0 check (reward_ads_snapshot >= 0),
  total_ads_snapshot       bigint not null default 0 check (total_ads_snapshot >= 0),
  points_snapshot          numeric(18,6) not null default 0 check (points_snapshot >= 0),
  plays_snapshot           bigint not null default 0 check (plays_snapshot >= 0),
  minutes_snapshot         bigint not null default 0 check (minutes_snapshot >= 0),
  country_code             char(2) check (country_code is null or country_code ~ '^[A-Z]{2}$'),
  applicant_note           text not null default '' check (char_length(applicant_note) <= 2000),
  review_note              text not null default '' check (char_length(review_note) <= 2000),
  reviewed_by              uuid references public.profiles (id) on delete set null,
  reviewed_at              timestamptz,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now()
);

create unique index if not exists monetization_apps_one_open_idx
  on public.monetization_applications (creator_id)
  where status in ('pending', 'under_review');

create index if not exists monetization_apps_status_idx
  on public.monetization_applications (status, created_at desc);

alter table public.monetization_applications enable row level security;
revoke all on public.monetization_applications from public, anon, authenticated;
grant select on public.monetization_applications to authenticated;
grant select, insert, update on public.monetization_applications to service_role;

drop policy if exists "monetization_apps_read" on public.monetization_applications;
create policy "monetization_apps_read"
  on public.monetization_applications for select
  to authenticated
  using (creator_id = auth.uid() or public.is_moderator_aal2());

-- Payout records: tax withholding & fees are settled at payout time only.
alter table public.payouts
  add column if not exists currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  add column if not exists gross_amount numeric(12,2),
  add column if not exists tax_jurisdiction text not null default '' check (char_length(tax_jurisdiction) <= 40),
  add column if not exists tax_rate numeric(6,4) not null default 0 check (tax_rate >= 0 and tax_rate <= 1),
  add column if not exists tax_withheld_amount numeric(12,2) not null default 0 check (tax_withheld_amount >= 0),
  add column if not exists fee_amount numeric(12,2) not null default 0 check (fee_amount >= 0),
  add column if not exists net_paid_amount numeric(12,2) check (net_paid_amount is null or net_paid_amount >= 0),
  add column if not exists country_code char(2) check (country_code is null or country_code ~ '^[A-Z]{2}$'),
  add column if not exists payout_method text not null default 'manual'
    check (payout_method in ('manual', 'bank_transfer', 'wire', 'payoneer', 'other')),
  add column if not exists payout_destination_ref text not null default ''
    check (char_length(payout_destination_ref) <= 200),
  add column if not exists receipt_bucket text not null default 'payout-receipts'
    check (receipt_bucket = 'payout-receipts'),
  add column if not exists receipt_storage_path text check (
    receipt_storage_path is null
    or (char_length(receipt_storage_path) between 5 and 500 and receipt_storage_path not like '%..%')
  ),
  add column if not exists receipt_mime_type text,
  add column if not exists receipt_sha256 text check (
    receipt_sha256 is null or receipt_sha256 ~ '^[0-9a-f]{64}$'
  ),
  add column if not exists receipt_uploaded_by uuid references public.profiles (id) on delete set null,
  add column if not exists receipt_uploaded_at timestamptz,
  add column if not exists external_tx_ref text not null default '' check (char_length(external_tx_ref) <= 200),
  add column if not exists rejection_reason text not null default '' check (char_length(rejection_reason) <= 1000),
  add column if not exists reviewed_by uuid references public.profiles (id) on delete set null,
  add column if not exists reviewed_at timestamptz,
  add column if not exists paid_by uuid references public.profiles (id) on delete set null,
  add column if not exists paid_at timestamptz,
  add column if not exists updated_at timestamptz not null default now();

update public.payouts
   set gross_amount = amount
 where gross_amount is null;

do $$
declare
  v_con record;
begin
  for v_con in
    select conname
      from pg_constraint
     where conrelid = 'public.payouts'::regclass
       and contype = 'c'
       and pg_get_constraintdef(oid) ilike '%status%'
  loop
    execute format('alter table public.payouts drop constraint %I', v_con.conname);
  end loop;

  alter table public.payouts
    add constraint payouts_status_check
    check (status in ('pending', 'under_review', 'approved', 'paid', 'rejected', 'cancelled'));
end;
$$;

alter table public.payouts enable row level security;

drop policy if exists "payouts_creator_read_own" on public.payouts;
create policy "payouts_creator_read_own"
  on public.payouts for select
  to authenticated
  using (creator_id = auth.uid() or public.is_moderator_aal2());

-- Private Storage bucket: payout-receipts
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'payout-receipts',
  'payout-receipts',
  false,
  10485760, -- 10 MiB
  array['application/pdf', 'image/png', 'image/jpeg', 'image/webp']
)
on conflict (id) do update
   set public = false,
       file_size_limit = excluded.file_size_limit,
       allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "payout_receipts_mod_write" on storage.objects;
create policy "payout_receipts_mod_write"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'payout-receipts'
    and public.is_moderator_aal2()
    and name not like '%..%'
  );

drop policy if exists "payout_receipts_read" on storage.objects;
create policy "payout_receipts_read"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'payout-receipts'
    and (
      public.is_moderator_aal2()
      or exists (
        select 1
          from public.payouts p
         where p.creator_id = auth.uid()
           and p.receipt_bucket = 'payout-receipts'
           and p.receipt_storage_path = storage.objects.name
      )
    )
  );

-- Monetization application RPC (5,000 ads played for Founding Devs; 10,000 standard).
create or replace function public.submit_monetization_application(
  p_country_code text default null,
  p_applicant_note text default ''
)
returns uuid
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_dp public.developer_profiles%rowtype;
  v_threshold integer;
  v_feed_ads bigint;
  v_reward_ads bigint;
  v_total_ads bigint;
  v_points numeric(18,6);
  v_plays bigint;
  v_seconds bigint;
  v_app_id uuid;
  v_country text := upper(nullif(trim(p_country_code), ''));
begin
  if v_uid is null or not public.is_developer() then
    raise exception 'Developer access required.' using errcode = '42501';
  end if;

  if v_country is not null and v_country !~ '^[A-Z]{2}$' then
    v_country := null;
  end if;

  select * into v_dp
    from public.developer_profiles
   where id = v_uid
     for update;

  if v_dp.is_monetized and v_dp.monetization_status = 'approved' then
    raise exception 'Your developer account is already monetized.' using errcode = '22023';
  end if;

  if exists (
    select 1 from public.monetization_applications
     where creator_id = v_uid and status in ('pending', 'under_review')
  ) then
    raise exception 'You already have an open monetization application.' using errcode = '22023';
  end if;

  v_threshold := public.get_monetization_ad_threshold(v_uid);

  select
    count(distinct a.event_id) filter (where a.event_type = 'feed_card_6scroll'),
    count(distinct a.event_id) filter (where a.event_type = 'reward_ad'),
    count(distinct a.event_id),
    coalesce(sum(a.attributed_points), 0)
    into v_feed_ads, v_reward_ads, v_total_ads, v_points
    from public.ad_point_attributions a
    join public.ad_point_events e
      on e.id = a.event_id
     and e.is_verified = true
   where a.creator_id = v_uid;

  select coalesce(sum(plays), 0), coalesce(sum(active_play_seconds), 0)
    into v_plays, v_seconds
    from public.game_play_stats
   where creator_id = v_uid;

  if v_total_ads < v_threshold then
    raise exception 'Need at least % verified ads played to apply (currently %).',
      v_threshold, v_total_ads
      using errcode = '22023';
  end if;

  insert into public.monetization_applications (
    creator_id, status, is_founding_snapshot, ads_threshold_snapshot,
    feed_ads_snapshot, reward_ads_snapshot, total_ads_snapshot,
    points_snapshot, plays_snapshot, minutes_snapshot,
    country_code, applicant_note
  ) values (
    v_uid, 'pending', v_dp.is_founding_dev, v_threshold,
    v_feed_ads, v_reward_ads, v_total_ads,
    v_points, v_plays, floor(v_seconds / 60),
    v_country, left(coalesce(p_applicant_note, ''), 2000)
  )
  returning id into v_app_id;

  perform set_config('forgevyn.internal', 'on', true);
  update public.developer_profiles
     set monetization_status = 'requested'
   where id = v_uid;
  perform set_config('forgevyn.internal', 'off', true);

  insert into public.monetization_audit_log (
    actor_id, actor_aal, target_creator_id, action,
    entity_type, entity_id, previous_state, new_state, reason
  ) values (
    v_uid, auth.jwt() ->> 'aal', v_uid, 'application_submitted',
    'monetization_application', v_app_id,
    jsonb_build_object('monetization_status', v_dp.monetization_status, 'is_monetized', v_dp.is_monetized),
    jsonb_build_object(
      'monetization_status', 'requested',
      'is_founding_dev', v_dp.is_founding_dev,
      'ads_threshold', v_threshold,
      'total_ads_played', v_total_ads,
      'points', v_points
    ),
    left(coalesce(p_applicant_note, ''), 2000)
  );

  return v_app_id;
end;
$$;

revoke all on function public.submit_monetization_application(text, text) from public, anon;
grant execute on function public.submit_monetization_application(text, text) to authenticated;

create or replace function public.review_monetization_application(
  p_application_id uuid,
  p_decision text,
  p_review_note text default ''
)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_mod uuid := public.require_moderator_aal2();
  v_app public.monetization_applications%rowtype;
  v_dp public.developer_profiles%rowtype;
begin
  if p_decision not in ('approved', 'rejected') then
    raise exception 'Decision must be approved or rejected.' using errcode = '22023';
  end if;

  select * into v_app
    from public.monetization_applications
   where id = p_application_id
     for update;

  if not found or v_app.status not in ('pending', 'under_review') then
    raise exception 'Open application not found.' using errcode = '22023';
  end if;

  select * into v_dp
    from public.developer_profiles
   where id = v_app.creator_id
     for update;

  update public.monetization_applications
     set status = p_decision,
         review_note = left(coalesce(p_review_note, ''), 2000),
         reviewed_by = v_mod,
         reviewed_at = now(),
         updated_at = now()
   where id = v_app.id;

  perform set_config('forgevyn.internal', 'on', true);
  if p_decision = 'approved' then
    update public.developer_profiles
       set is_monetized = true,
           monetization_status = 'approved',
           monetized_at = now(),
           monetized_by = v_mod,
           monetization_reviewed_at = now(),
           monetization_reviewed_by = v_mod
     where id = v_app.creator_id;
  else
    update public.developer_profiles
       set is_monetized = false,
           monetization_status = 'rejected',
           monetization_reviewed_at = now(),
           monetization_reviewed_by = v_mod
     where id = v_app.creator_id;
  end if;
  perform set_config('forgevyn.internal', 'off', true);

  insert into public.monetization_audit_log (
    actor_id, actor_aal, target_creator_id, action,
    entity_type, entity_id, previous_state, new_state, reason
  ) values (
    v_mod, auth.jwt() ->> 'aal', v_app.creator_id,
    case when p_decision = 'approved' then 'application_approved' else 'application_rejected' end,
    'monetization_application', v_app.id,
    jsonb_build_object('monetization_status', v_dp.monetization_status, 'is_monetized', v_dp.is_monetized),
    jsonb_build_object('monetization_status', p_decision, 'is_monetized', p_decision = 'approved'),
    left(coalesce(p_review_note, ''), 2000)
  );
end;
$$;

revoke all on function public.review_monetization_application(uuid, text, text) from public, anon;
grant execute on function public.review_monetization_application(uuid, text, text) to authenticated;

create or replace function public.unmonetize_developer(
  p_creator_id uuid,
  p_reason text
)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_mod uuid := public.require_moderator_aal2();
  v_reason text := nullif(trim(p_reason), '');
  v_dp public.developer_profiles%rowtype;
begin
  if v_reason is null or char_length(v_reason) > 1000 then
    raise exception 'A reason (1-1000 chars) is required to unmonetize.' using errcode = '22023';
  end if;

  select * into v_dp
    from public.developer_profiles
   where id = p_creator_id
     for update;

  if not found then
    raise exception 'Developer profile not found.' using errcode = '22023';
  end if;

  perform set_config('forgevyn.internal', 'on', true);
  update public.developer_profiles
     set is_monetized = false,
         monetization_status = 'unmonetized',
         unmonetized_at = now(),
         unmonetized_by = v_mod,
         unmonetized_reason = v_reason,
         monetization_reviewed_at = now(),
         monetization_reviewed_by = v_mod
   where id = p_creator_id;
  perform set_config('forgevyn.internal', 'off', true);

  insert into public.monetization_audit_log (
    actor_id, actor_aal, target_creator_id, action,
    entity_type, entity_id, previous_state, new_state, reason
  ) values (
    v_mod, auth.jwt() ->> 'aal', p_creator_id, 'unmonetized',
    'developer_profile', p_creator_id,
    jsonb_build_object('monetization_status', v_dp.monetization_status, 'is_monetized', v_dp.is_monetized),
    jsonb_build_object('monetization_status', 'unmonetized', 'is_monetized', false),
    v_reason
  );
end;
$$;

revoke all on function public.unmonetize_developer(uuid, text) from public, anon;
grant execute on function public.unmonetize_developer(uuid, text) to authenticated;

-- Payout request: locked $50.00 minimum + FOR UPDATE balance lock.
create or replace function public.request_payout_v2(
  p_payout_method text default 'manual',
  p_payout_destination_ref text default '',
  p_country_code text default null
)
returns uuid
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_balance numeric(12,2);
  v_payout_id uuid;
  v_country text := upper(nullif(trim(p_country_code), ''));
begin
  if v_uid is null then
    raise exception 'Sign in to request a payout.' using errcode = '42501';
  end if;

  if not public.is_monetized_developer(v_uid) then
    raise exception 'Monetization must be active to request a payout.' using errcode = '42501';
  end if;

  if p_payout_method not in ('manual', 'bank_transfer', 'wire', 'payoneer', 'other') then
    raise exception 'Invalid payout method.' using errcode = '22023';
  end if;

  if v_country is not null and v_country !~ '^[A-Z]{2}$' then
    v_country := null;
  end if;

  select balance into v_balance
    from public.profiles
   where id = v_uid
     for update;

  if v_balance is null or v_balance < 50.00 then
    raise exception 'Minimum payout is $50.00 (current balance: $%).', coalesce(v_balance, 0)
      using errcode = '22023';
  end if;

  if exists (
    select 1 from public.payouts
     where creator_id = v_uid and status in ('pending', 'under_review', 'approved')
  ) then
    raise exception 'You already have an active payout in progress.' using errcode = '22023';
  end if;

  perform set_config('forgevyn.internal', 'on', true);

  insert into public.payouts (
    creator_id, amount, gross_amount, currency, status,
    country_code, payout_method, payout_destination_ref, receipt_bucket
  ) values (
    v_uid, v_balance, v_balance, 'USD', 'pending',
    v_country, p_payout_method, left(coalesce(p_payout_destination_ref, ''), 200),
    'payout-receipts'
  )
  returning id into v_payout_id;

  update public.profiles
     set balance = 0
   where id = v_uid;

  perform set_config('forgevyn.internal', 'off', true);

  insert into public.monetization_audit_log (
    actor_id, actor_aal, target_creator_id, action,
    entity_type, entity_id, previous_state, new_state, reason
  ) values (
    v_uid, auth.jwt() ->> 'aal', v_uid, 'payout_requested',
    'payout', v_payout_id,
    jsonb_build_object('balance', v_balance),
    jsonb_build_object('balance', 0, 'payout_status', 'pending', 'gross_amount', v_balance),
    'Creator requested payout'
  );

  return v_payout_id;
end;
$$;

revoke all on function public.request_payout_v2(text, text, text) from public, anon;
grant execute on function public.request_payout_v2(text, text, text) to authenticated;

-- Moderator payout settlement (taxes withheld HERE, with automatic balance refund on reject/cancel).
create or replace function public.manage_payout_status(
  p_payout_id uuid,
  p_new_status text,
  p_tax_jurisdiction text default null,
  p_tax_rate numeric default null,
  p_tax_withheld_amount numeric default null,
  p_fee_amount numeric default null,
  p_external_tx_ref text default null,
  p_reason text default ''
)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_mod uuid := public.require_moderator_aal2();
  v_p public.payouts%rowtype;
  v_tax_rate numeric(6,4);
  v_tax numeric(12,2);
  v_fee numeric(12,2);
  v_net numeric(12,2);
begin
  select * into v_p
    from public.payouts
   where id = p_payout_id
     for update;

  if not found then
    raise exception 'Payout record not found.' using errcode = '22023';
  end if;

  if not (
    (v_p.status = 'pending' and p_new_status in ('under_review', 'approved', 'rejected', 'cancelled'))
    or (v_p.status = 'under_review' and p_new_status in ('approved', 'rejected', 'cancelled'))
    or (v_p.status = 'approved' and p_new_status in ('paid', 'rejected'))
  ) then
    raise exception 'Invalid payout transition from % to %.', v_p.status, p_new_status
      using errcode = '22023';
  end if;

  v_tax_rate := coalesce(p_tax_rate, v_p.tax_rate, 0);
  if v_tax_rate < 0 or v_tax_rate > 1 then
    raise exception 'tax_rate must be between 0 and 1.' using errcode = '22023';
  end if;

  v_tax := coalesce(
    p_tax_withheld_amount,
    case when p_tax_rate is not null
      then round(coalesce(v_p.gross_amount, v_p.amount) * v_tax_rate, 2)
      else v_p.tax_withheld_amount
    end,
    0
  );
  v_fee := coalesce(p_fee_amount, v_p.fee_amount, 0);

  if v_tax < 0 or v_fee < 0 or (v_tax + v_fee) > coalesce(v_p.gross_amount, v_p.amount) then
    raise exception 'Tax withheld and fees cannot be negative or exceed gross payout amount.'
      using errcode = '22023';
  end if;

  v_net := coalesce(v_p.gross_amount, v_p.amount) - v_tax - v_fee;

  if p_new_status = 'paid'
     and coalesce(nullif(trim(p_external_tx_ref), ''), v_p.external_tx_ref) = '' then
    raise exception 'External transaction reference is required to mark payout paid.'
      using errcode = '22023';
  end if;

  update public.payouts
     set status = p_new_status,
         tax_jurisdiction = coalesce(left(nullif(trim(p_tax_jurisdiction), ''), 40), tax_jurisdiction),
         tax_rate = v_tax_rate,
         tax_withheld_amount = v_tax,
         fee_amount = v_fee,
         net_paid_amount = case when p_new_status in ('approved', 'paid') then v_net else net_paid_amount end,
         external_tx_ref = coalesce(nullif(trim(p_external_tx_ref), ''), external_tx_ref),
         rejection_reason = case when p_new_status in ('rejected', 'cancelled') then left(coalesce(p_reason, ''), 1000) else rejection_reason end,
         reviewed_by = v_mod,
         reviewed_at = now(),
         paid_by = case when p_new_status = 'paid' then v_mod else paid_by end,
         paid_at = case when p_new_status = 'paid' then now() else paid_at end,
         updated_at = now()
   where id = v_p.id;

  if p_new_status in ('rejected', 'cancelled') then
    perform set_config('forgevyn.internal', 'on', true);
    update public.profiles
       set balance = balance + v_p.amount
     where id = v_p.creator_id;
    perform set_config('forgevyn.internal', 'off', true);
  end if;

  insert into public.monetization_audit_log (
    actor_id, actor_aal, target_creator_id, action,
    entity_type, entity_id, previous_state, new_state, reason
  ) values (
    v_mod, auth.jwt() ->> 'aal', v_p.creator_id, 'payout_status_changed',
    'payout', v_p.id,
    jsonb_build_object('status', v_p.status, 'tax_withheld_amount', v_p.tax_withheld_amount, 'fee_amount', v_p.fee_amount),
    jsonb_build_object('status', p_new_status, 'tax_rate', v_tax_rate, 'tax_withheld_amount', v_tax, 'fee_amount', v_fee, 'net_paid_amount', v_net),
    left(coalesce(p_reason, ''), 2000)
  );
end;
$$;

revoke all on function public.manage_payout_status(uuid, text, text, numeric, numeric, numeric, text, text) from public, anon;
grant execute on function public.manage_payout_status(uuid, text, text, numeric, numeric, numeric, text, text) to authenticated;

create or replace function public.attach_payout_receipt(
  p_payout_id uuid,
  p_storage_path text,
  p_mime_type text,
  p_sha256 text
)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_mod uuid := public.require_moderator_aal2();
  v_p public.payouts%rowtype;
  v_path text := nullif(trim(p_storage_path), '');
begin
  if v_path is null or v_path like '%..%' or char_length(v_path) > 500 then
    raise exception 'Invalid receipt storage path.' using errcode = '22023';
  end if;

  if p_mime_type not in ('application/pdf', 'image/png', 'image/jpeg', 'image/webp') then
    raise exception 'Unsupported receipt MIME type.' using errcode = '22023';
  end if;

  if p_sha256 is null or lower(p_sha256) !~ '^[0-9a-f]{64}$' then
    raise exception 'Valid 64-char SHA-256 hex digest required.' using errcode = '22023';
  end if;

  select * into v_p
    from public.payouts
   where id = p_payout_id
     for update;

  if not found then
    raise exception 'Payout record not found.' using errcode = '22023';
  end if;

  update public.payouts
     set receipt_bucket = 'payout-receipts',
         receipt_storage_path = v_path,
         receipt_mime_type = p_mime_type,
         receipt_sha256 = lower(p_sha256),
         receipt_uploaded_by = v_mod,
         receipt_uploaded_at = now(),
         updated_at = now()
   where id = v_p.id;

  insert into public.monetization_audit_log (
    actor_id, actor_aal, target_creator_id, action,
    entity_type, entity_id, previous_state, new_state, reason
  ) values (
    v_mod, auth.jwt() ->> 'aal', v_p.creator_id, 'payout_receipt_attached',
    'payout', v_p.id,
    jsonb_build_object('receipt_storage_path', v_p.receipt_storage_path),
    jsonb_build_object('receipt_storage_path', v_path, 'receipt_sha256', lower(p_sha256)),
    'Receipt attached'
  );
end;
$$;

revoke all on function public.attach_payout_receipt(uuid, text, text, text) from public, anon;
grant execute on function public.attach_payout_receipt(uuid, text, text, text) to authenticated;

-- Retire legacy $10 request_payout() and 10k-plays-only request_monetization()
-- so the $50 payout minimum and 5,000/10,000 ad thresholds are the only paths.
revoke execute on function public.request_payout() from authenticated;
revoke execute on function public.request_monetization() from authenticated;


-- ---------------------------------------------------------------------------
-- 6. MONETIZED DEV <-> MOD MESSAGING, `mod-support-images` & 3 IMAGES/DAY CAP
-- ---------------------------------------------------------------------------
create table if not exists public.mod_support_threads (
  id              uuid primary key default gen_random_uuid(),
  developer_id    uuid not null references public.developer_profiles (id) on delete cascade,
  subject         text not null check (char_length(trim(subject)) between 3 and 160),
  status          text not null default 'open'
                  check (status in ('open', 'waiting_dev', 'waiting_mod', 'resolved', 'closed')),
  last_message_at timestamptz not null default now(),
  closed_by       uuid references public.profiles (id) on delete set null,
  closed_at       timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create index if not exists mod_support_threads_dev_idx
  on public.mod_support_threads (developer_id, last_message_at desc);

create index if not exists mod_support_threads_status_idx
  on public.mod_support_threads (status, last_message_at desc);

create table if not exists public.mod_support_messages (
  id          uuid primary key default gen_random_uuid(),
  thread_id   uuid not null references public.mod_support_threads (id) on delete cascade,
  sender_id   uuid not null references public.profiles (id) on delete cascade,
  sender_role text not null check (sender_role in ('developer', 'moderator')),
  body        text not null default '' check (char_length(body) <= 4000),
  created_at  timestamptz not null default now(),
  deleted_at  timestamptz
);

create index if not exists mod_support_messages_thread_idx
  on public.mod_support_messages (thread_id, created_at asc);

create table if not exists public.mod_support_attachments (
  id             uuid primary key default gen_random_uuid(),
  message_id     uuid not null references public.mod_support_messages (id) on delete cascade,
  thread_id      uuid not null references public.mod_support_threads (id) on delete cascade,
  uploader_id    uuid not null references public.profiles (id) on delete cascade,
  uploader_role  text not null check (uploader_role in ('developer', 'moderator')),
  storage_bucket text not null default 'mod-support-images' check (storage_bucket = 'mod-support-images'),
  storage_path   text not null check (char_length(storage_path) between 5 and 500 and storage_path not like '%..%'),
  mime_type      text not null check (mime_type in ('image/png', 'image/jpeg', 'image/webp')),
  byte_size      bigint not null check (byte_size > 0 and byte_size <= 5242880),
  sha256         text check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$'),
  created_at     timestamptz not null default now(),
  constraint mod_support_attachments_path_unique unique (storage_bucket, storage_path)
);

create index if not exists mod_support_attach_quota_idx
  on public.mod_support_attachments (uploader_id, created_at desc)
  where uploader_role = 'developer';

create or replace function public.mod_support_dev_images_used_today(p_user_id uuid)
returns integer
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select greatest(
    (
      select count(*)::integer
        from public.mod_support_attachments a
       where a.uploader_id = p_user_id
         and a.uploader_role = 'developer'
         and a.created_at >= (date_trunc('day', now() at time zone 'utc') at time zone 'utc')
    ),
    (
      select count(*)::integer
        from storage.objects o
       where o.bucket_id = 'mod-support-images'
         and (storage.foldername(o.name))[2] = p_user_id::text
         and o.created_at >= (date_trunc('day', now() at time zone 'utc') at time zone 'utc')
    )
  );
$$;

revoke all on function public.mod_support_dev_images_used_today(uuid) from public, anon;
grant execute on function public.mod_support_dev_images_used_today(uuid) to authenticated, service_role;

create or replace function public.enforce_mod_support_image_quota()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_day_start timestamptz := date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  v_used integer;
begin
  if new.uploader_role = 'moderator' then
    if not exists (select 1 from public.moderators where user_id = new.uploader_id) then
      raise exception 'Only moderators may attach with moderator role.' using errcode = '42501';
    end if;
    return new;
  end if;

  if not public.is_monetized_developer(new.uploader_id) then
    raise exception 'Only monetized developers can upload moderation support images.'
      using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(hashtext('mod_support_img:' || new.uploader_id::text));

  select count(*)::integer into v_used
    from public.mod_support_attachments a
   where a.uploader_id = new.uploader_id
     and a.uploader_role = 'developer'
     and a.created_at >= v_day_start;

  if v_used >= 3 then
    raise exception 'Daily image limit reached (3 images per UTC day for developers).'
      using errcode = 'P0001';
  end if;

  return new;
end;
$$;

drop trigger if exists mod_support_attachments_quota on public.mod_support_attachments;
create trigger mod_support_attachments_quota
  before insert on public.mod_support_attachments
  for each row execute function public.enforce_mod_support_image_quota();

alter table public.mod_support_threads enable row level security;
alter table public.mod_support_messages enable row level security;
alter table public.mod_support_attachments enable row level security;

revoke all on public.mod_support_threads from public, anon, authenticated;
revoke all on public.mod_support_messages from public, anon, authenticated;
revoke all on public.mod_support_attachments from public, anon, authenticated;

grant select on public.mod_support_threads to authenticated;
grant select on public.mod_support_messages to authenticated;
grant select on public.mod_support_attachments to authenticated;
grant select, insert, update on public.mod_support_threads to service_role;
grant select, insert, update on public.mod_support_messages to service_role;
grant select, insert on public.mod_support_attachments to service_role;

drop policy if exists "mod_support_threads_read" on public.mod_support_threads;
create policy "mod_support_threads_read"
  on public.mod_support_threads for select
  to authenticated
  using (developer_id = auth.uid() or public.is_moderator_aal2());

drop policy if exists "mod_support_messages_read" on public.mod_support_messages;
create policy "mod_support_messages_read"
  on public.mod_support_messages for select
  to authenticated
  using (
    public.is_moderator_aal2()
    or exists (
      select 1 from public.mod_support_threads t
       where t.id = mod_support_messages.thread_id
         and t.developer_id = auth.uid()
    )
  );

drop policy if exists "mod_support_attachments_read" on public.mod_support_attachments;
create policy "mod_support_attachments_read"
  on public.mod_support_attachments for select
  to authenticated
  using (
    public.is_moderator_aal2()
    or exists (
      select 1 from public.mod_support_threads t
       where t.id = mod_support_attachments.thread_id
         and t.developer_id = auth.uid()
    )
  );

-- Private Storage bucket: mod-support-images (<thread_id>/<uploader_id>/<uuid>.<ext>)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'mod-support-images',
  'mod-support-images',
  false,
  5242880, -- 5 MiB
  array['image/png', 'image/jpeg', 'image/webp']
)
on conflict (id) do update
   set public = false,
       file_size_limit = excluded.file_size_limit,
       allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "mod_support_images_read" on storage.objects;
create policy "mod_support_images_read"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'mod-support-images'
    and (
      public.is_moderator_aal2()
      or exists (
        select 1 from public.mod_support_threads t
         where t.id::text = (storage.foldername(storage.objects.name))[1]
           and t.developer_id = auth.uid()
      )
    )
  );

drop policy if exists "mod_support_images_upload" on storage.objects;
create policy "mod_support_images_upload"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'mod-support-images'
    and name not like '%..%'
    and (storage.foldername(name))[2] = auth.uid()::text
    and (
      public.is_moderator_aal2()
      or (
        public.is_monetized_developer(auth.uid())
        and exists (
          select 1 from public.mod_support_threads t
           where t.id::text = (storage.foldername(storage.objects.name))[1]
             and t.developer_id = auth.uid()
             and t.status <> 'closed'
        )
        and public.mod_support_dev_images_used_today(auth.uid()) < 3
      )
    )
  );

create or replace function public.create_mod_support_thread(
  p_subject text,
  p_body text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_subject text := nullif(trim(p_subject), '');
  v_body text := trim(coalesce(p_body, ''));
  v_thread_id uuid;
begin
  if v_uid is null or not public.is_monetized_developer(v_uid) then
    raise exception 'Only monetized developers can message moderation.' using errcode = '42501';
  end if;

  if v_subject is null or char_length(v_subject) < 3 or char_length(v_subject) > 160 then
    raise exception 'Subject must be 3-160 characters.' using errcode = '22023';
  end if;

  if char_length(v_body) = 0 or char_length(v_body) > 4000 then
    raise exception 'Message body must be 1-4000 characters.' using errcode = '22023';
  end if;

  insert into public.mod_support_threads (developer_id, subject, status, last_message_at)
  values (v_uid, v_subject, 'waiting_mod', now())
  returning id into v_thread_id;

  insert into public.mod_support_messages (thread_id, sender_id, sender_role, body)
  values (v_thread_id, v_uid, 'developer', v_body);

  return v_thread_id;
end;
$$;

revoke all on function public.create_mod_support_thread(text, text) from public, anon;
grant execute on function public.create_mod_support_thread(text, text) to authenticated;

create or replace function public.send_mod_support_message(
  p_thread_id uuid,
  p_body text,
  p_attachments jsonb default '[]'::jsonb
)
returns uuid
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_is_mod boolean := public.is_moderator_aal2();
  v_role text;
  v_thread public.mod_support_threads%rowtype;
  v_body text := trim(coalesce(p_body, ''));
  v_att_count integer := 0;
  v_message_id uuid;
  v_att jsonb;
  v_path text;
begin
  if v_uid is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;

  if public.is_moderator() and not v_is_mod then
    raise exception 'MFA (aal2) verification is required for moderator messaging.'
      using errcode = '42501';
  end if;

  select * into v_thread
    from public.mod_support_threads
   where id = p_thread_id
     for update;

  if not found then
    raise exception 'Thread not found.' using errcode = '22023';
  end if;

  if v_is_mod then
    v_role := 'moderator';
  elsif v_thread.developer_id = v_uid and public.is_monetized_developer(v_uid) then
    v_role := 'developer';
  else
    raise exception 'Only monetized developers and MFA-verified moderators can post here.'
      using errcode = '42501';
  end if;

  if v_thread.status = 'closed' and v_role = 'developer' then
    raise exception 'This thread is closed.' using errcode = '22023';
  end if;

  if jsonb_typeof(coalesce(p_attachments, '[]'::jsonb)) <> 'array' then
    raise exception 'Attachments must be a JSON array.' using errcode = '22023';
  end if;

  v_att_count := jsonb_array_length(coalesce(p_attachments, '[]'::jsonb));

  if char_length(v_body) = 0 and v_att_count = 0 then
    raise exception 'Message cannot be empty.' using errcode = '22023';
  end if;

  if char_length(v_body) > 4000 then
    raise exception 'Message exceeds 4000 characters.' using errcode = '22023';
  end if;

  if v_role = 'developer' and v_att_count > 0 then
    perform pg_advisory_xact_lock(hashtext('mod_support_img:' || v_uid::text));
    if (
      select count(*)::integer
        from public.mod_support_attachments a
       where a.uploader_id = v_uid
         and a.uploader_role = 'developer'
         and a.created_at >= (date_trunc('day', now() at time zone 'utc') at time zone 'utc')
    ) + v_att_count > 3 then
      raise exception 'Daily image limit exceeded (max 3 images per UTC day for developers).'
        using errcode = 'P0001';
    end if;
  end if;

  insert into public.mod_support_messages (thread_id, sender_id, sender_role, body)
  values (p_thread_id, v_uid, v_role, v_body)
  returning id into v_message_id;

  for v_att in select value from jsonb_array_elements(coalesce(p_attachments, '[]'::jsonb))
  loop
    v_path := nullif(trim(v_att ->> 'storage_path'), '');
    if v_path is null
       or v_path like '%..%'
       or split_part(v_path, '/', 1) <> p_thread_id::text
       or split_part(v_path, '/', 2) <> v_uid::text then
      raise exception 'Invalid attachment path.' using errcode = '22023';
    end if;

    insert into public.mod_support_attachments (
      message_id, thread_id, uploader_id, uploader_role,
      storage_bucket, storage_path, mime_type, byte_size, sha256
    ) values (
      v_message_id,
      p_thread_id,
      v_uid,
      v_role,
      'mod-support-images',
      v_path,
      v_att ->> 'mime_type',
      (v_att ->> 'byte_size')::bigint,
      nullif(lower(trim(v_att ->> 'sha256')), '')
    );
  end loop;

  update public.mod_support_threads
     set status = case when v_role = 'developer' then 'waiting_mod' else 'waiting_dev' end,
         last_message_at = now(),
         updated_at = now()
   where id = p_thread_id;

  return v_message_id;
end;
$$;

revoke all on function public.send_mod_support_message(uuid, text, jsonb) from public, anon;
grant execute on function public.send_mod_support_message(uuid, text, jsonb) to authenticated;

create or replace function public.get_my_mod_support_image_quota()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_day_start timestamptz := date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  v_used integer;
begin
  if v_uid is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;

  if public.is_moderator() then
    return jsonb_build_object(
      'role', 'moderator',
      'unlimited', true,
      'daily_limit', null,
      'used_today', 0,
      'remaining', null,
      'resets_at_utc', v_day_start + interval '1 day'
    );
  end if;

  v_used := public.mod_support_dev_images_used_today(v_uid);

  return jsonb_build_object(
    'role', 'developer',
    'unlimited', false,
    'daily_limit', 3,
    'used_today', v_used,
    'remaining', greatest(3 - v_used, 0),
    'resets_at_utc', v_day_start + interval '1 day'
  );
end;
$$;

revoke all on function public.get_my_mod_support_image_quota() from public, anon;
grant execute on function public.get_my_mod_support_image_quota() to authenticated;

create or replace function public.set_mod_support_thread_status(
  p_thread_id uuid,
  p_status text
)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_mod uuid := public.require_moderator_aal2();
begin
  if p_status not in ('open', 'waiting_dev', 'waiting_mod', 'resolved', 'closed') then
    raise exception 'Invalid thread status.' using errcode = '22023';
  end if;

  update public.mod_support_threads
     set status = p_status,
         closed_by = case when p_status = 'closed' then v_mod else null end,
         closed_at = case when p_status = 'closed' then now() else null end,
         updated_at = now()
   where id = p_thread_id;

  if not found then
    raise exception 'Thread not found.' using errcode = '22023';
  end if;
end;
$$;

revoke all on function public.set_mod_support_thread_status(uuid, text) from public, anon;
grant execute on function public.set_mod_support_thread_status(uuid, text) to authenticated;

notify pgrst, 'reload schema';