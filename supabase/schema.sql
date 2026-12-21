-- ============================================================================
-- ForgeVyn.com — full database setup
-- Paste this entire file into the Supabase SQL Editor and click "Run".
-- Safe to run on a fresh project, and safe to run twice.
-- ============================================================================


-- ---------------------------------------------------------------------------
-- 1. PROFILES  (one row per auth user)
-- ---------------------------------------------------------------------------
create table if not exists public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  username    text not null,
  tier        text not null default 'free'
              check (tier in ('free', 'tier100', 'tier500', 'tier1000')),
  game_count  integer not null default 0 check (game_count >= 0),
  balance     numeric(12,2) not null default 0 check (balance >= 0),
  created_at  timestamptz not null default now(),
  constraint profiles_username_format
    check (username ~ '^[A-Za-z0-9_]{3,30}$')
);

-- usernames are unique regardless of capitalisation ("Alice" = "alice")
create unique index if not exists profiles_username_unique
  on public.profiles (lower(username));


-- ---------------------------------------------------------------------------
-- 2. GAMES
-- ---------------------------------------------------------------------------
create table if not exists public.games (
  id            uuid primary key default gen_random_uuid(),
  creator_id    uuid not null references public.profiles (id) on delete cascade,
  title         text not null
                check (char_length(trim(title)) between 1 and 120),
  description   text not null default '',
  hashtags      text[] not null default '{}',      -- e.g. '{puzzle,2d,arcade}' (no '#' symbol)
  thumbnail_url text,
  game_code     text not null default '',           -- the game's HTML/JS bundle
  asset_bytes   bigint not null default 0           -- uploaded assets (thumbnails, sprites, etc.)
                check (asset_bytes >= 0),
  aspect_ratio  text not null default '16:9'
                check (aspect_ratio in ('16:9', '9:16')),
  ad_mode       text not null default 'normal'
                check (ad_mode in ('normal', 'custom')),
  is_published  boolean not null default true,      -- true = visible to everyone, false = hidden draft
  likes_count   integer not null default 0 check (likes_count >= 0),
  saves_count   integer not null default 0 check (saves_count >= 0),
  storage_bytes bigint generated always as (
    coalesce(octet_length(game_code), 0)::bigint
    + case
        when thumbnail_url like 'data:%'
          then coalesce(octet_length(thumbnail_url), 0)::bigint
        else 0::bigint
      end
    + greatest(asset_bytes, 0)
  ) stored,
  created_at    timestamptz not null default now()
);


-- ---------------------------------------------------------------------------
-- 3. AD IMPRESSIONS  (revenue log, one row per ad view)
-- ---------------------------------------------------------------------------
create table if not exists public.ad_impressions (
  id            uuid primary key default gen_random_uuid(),
  game_id       uuid not null references public.games (id) on delete cascade,
  creator_id    uuid not null references public.profiles (id) on delete cascade,
  region_tier   text not null check (region_tier in ('Tier 1', 'Tier 3')),
  cpm_rate      numeric(10,4) not null default 0 check (cpm_rate >= 0),   -- USD per 1000 views
  creator_share numeric(12,4) not null default 0 check (creator_share >= 0), -- creator's cut in USD
  created_at    timestamptz not null default now()
);


-- ---------------------------------------------------------------------------
-- 4. PAYOUTS
-- ---------------------------------------------------------------------------
create table if not exists public.payouts (
  id         uuid primary key default gen_random_uuid(),
  creator_id uuid not null references public.profiles (id) on delete cascade,
  amount     numeric(12,2) not null check (amount > 0),
  status     text not null default 'pending'
             check (status in ('pending', 'approved', 'paid')),
  created_at timestamptz not null default now()
);


-- ---------------------------------------------------------------------------
-- 5. INDEXES (make the app's queries fast)
-- ---------------------------------------------------------------------------
create index if not exists games_creator_idx
  on public.games (creator_id, created_at desc);

create index if not exists games_published_idx
  on public.games (created_at desc) where is_published;

create index if not exists games_hashtags_idx
  on public.games using gin (hashtags);

create index if not exists ad_impressions_creator_idx
  on public.ad_impressions (creator_id, created_at desc);

create index if not exists ad_impressions_game_idx
  on public.ad_impressions (game_id);

create index if not exists payouts_creator_idx
  on public.payouts (creator_id, created_at desc);


-- ---------------------------------------------------------------------------
-- 6. AUTOMATION
-- ---------------------------------------------------------------------------

-- 6a. When someone signs up, create their profile row automatically.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  base_username text;
begin
  base_username := coalesce(
    nullif(trim(new.raw_user_meta_data ->> 'username'), ''),
    'player_' || left(replace(new.id::text, '-', ''), 8)
  );

  -- keep only letters, numbers and underscores, and stay inside the 3-30 char rule
  base_username := regexp_replace(base_username, '[^A-Za-z0-9_]', '', 'g');
  if char_length(base_username) < 3 then
    base_username := 'player_' || left(replace(new.id::text, '-', ''), 8);
  end if;
  base_username := left(base_username, 24);

  begin
    insert into public.profiles (id, username) values (new.id, base_username);
  exception when unique_violation then
    -- username is taken: add a short piece of the user's id
    insert into public.profiles (id, username)
    values (
      new.id,
      left(base_username, 20) || '_' || left(replace(new.id::text, '-', ''), 6)
    );
  end;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();


-- 6b. Keep profiles.game_count in sync with the games table.
create or replace function public.sync_game_count()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('forgevyn.internal', 'on', true);

  if tg_op = 'INSERT' then
    update public.profiles
       set game_count = game_count + 1
     where id = new.creator_id;
  elsif tg_op = 'DELETE' then
    update public.profiles
       set game_count = greatest(game_count - 1, 0)
     where id = old.creator_id;
  end if;

  perform set_config('forgevyn.internal', 'off', true);
  return null;
end;
$$;

drop trigger if exists games_sync_game_count on public.games;
create trigger games_sync_game_count
  after insert or delete on public.games
  for each row execute function public.sync_game_count();


-- 6c. Users may only edit their own username. tier, balance and game_count
--     are money/admin fields and can only be changed from the dashboard,
--     the SQL editor or a service-role server action.
create or replace function public.protect_profile_fields()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if coalesce(current_setting('forgevyn.internal', true), '') = 'on'
     or coalesce(current_setting('request.jwt.claim.role', true), '')
        not in ('anon', 'authenticated') then
    return new;
  end if;

  new.tier       := old.tier;
  new.balance    := old.balance;
  new.game_count := old.game_count;
  return new;
end;
$$;

drop trigger if exists profiles_protect_fields on public.profiles;
create trigger profiles_protect_fields
  before update on public.profiles
  for each row execute function public.protect_profile_fields();


-- ---------------------------------------------------------------------------
-- 7. ROW LEVEL SECURITY
-- ---------------------------------------------------------------------------
alter table public.profiles       enable row level security;
alter table public.games          enable row level security;
alter table public.ad_impressions enable row level security;
alter table public.payouts        enable row level security;

-- PROFILES ---------------------------------------------------------------
drop policy if exists "profiles_public_read"    on public.profiles;
drop policy if exists "profiles_insert_own"     on public.profiles;
drop policy if exists "profiles_update_own"     on public.profiles;

create policy "profiles_public_read"
  on public.profiles for select
  to anon, authenticated
  using (true);

create policy "profiles_insert_own"
  on public.profiles for insert
  to authenticated
  with check (auth.uid() = id);

create policy "profiles_update_own"
  on public.profiles for update
  to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

-- DEVELOPER GATE ---------------------------------------------------------
-- A developer_profiles row is the real permission layer: only developers can
-- publish games and record earnings. Also shipped as a standalone one-time
-- script: supabase/developer-gate.sql
create or replace function public.is_developer()
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  return exists (
    select 1
      from public.developer_profiles
     where id = auth.uid()
  );
end;
$$;

revoke all on function public.is_developer() from public;
grant execute on function public.is_developer() to anon, authenticated;

-- GAMES ------------------------------------------------------------------
drop policy if exists "games_public_read_published" on public.games;
drop policy if exists "games_creator_read_own"      on public.games;
drop policy if exists "games_insert_own"            on public.games;
drop policy if exists "games_update_own"            on public.games;
drop policy if exists "games_delete_own"            on public.games;

-- anyone (even logged out) can view published games
create policy "games_public_read_published"
  on public.games for select
  to anon, authenticated
  using (is_published);

-- creators can also see their own unpublished drafts
create policy "games_creator_read_own"
  on public.games for select
  to authenticated
  using (auth.uid() = creator_id);

create policy "games_insert_own"
  on public.games for insert
  to authenticated
  with check (auth.uid() = creator_id and public.is_developer());

create policy "games_update_own"
  on public.games for update
  to authenticated
  using (auth.uid() = creator_id and public.is_developer())
  with check (auth.uid() = creator_id and public.is_developer());

create policy "games_delete_own"
  on public.games for delete
  to authenticated
  using (auth.uid() = creator_id and public.is_developer());

-- AD IMPRESSIONS ---------------------------------------------------------
drop policy if exists "impressions_creator_read_own"   on public.ad_impressions;
drop policy if exists "impressions_creator_insert_own" on public.ad_impressions;

-- earnings data is private: only the creator can read their own impressions
create policy "impressions_creator_read_own"
  on public.ad_impressions for select
  to authenticated
  using (creator_id = auth.uid());

create policy "impressions_creator_insert_own"
  on public.ad_impressions for insert
  to authenticated
  with check (
    creator_id = auth.uid()
    and public.is_developer()
    and exists (
      select 1 from public.games g
      where g.id = ad_impressions.game_id
        and g.creator_id = auth.uid()
    )
  );

-- PAYOUTS ----------------------------------------------------------------
drop policy if exists "payouts_creator_read_own" on public.payouts;

-- creators can see their payouts but never create or approve them;
-- you (admin) insert them from the SQL editor or with the service-role key
create policy "payouts_creator_read_own"
  on public.payouts for select
  to authenticated
  using (creator_id = auth.uid());


-- ---------------------------------------------------------------------------
-- 8. PERMISSIONS
-- ---------------------------------------------------------------------------
grant usage on schema public to anon, authenticated;

grant select          on public.profiles       to anon, authenticated;
grant insert, update  on public.profiles       to authenticated;

grant select          on public.games          to anon, authenticated;
grant insert, update, delete on public.games   to authenticated;

grant select, insert  on public.ad_impressions to authenticated;
grant select          on public.payouts        to authenticated;


-- ---------------------------------------------------------------------------
-- 9. DEVELOPER PROFILES  (creator onboarding — /developer/register)
--    Also available as a standalone one-time script:
--    supabase/developer-profiles.sql
-- ---------------------------------------------------------------------------
create table if not exists public.developer_profiles (
  id                  uuid primary key references public.profiles (id) on delete cascade,
  developer_name      text not null
                      check (char_length(trim(developer_name)) between 2 and 60),
  team_name           text not null
                      check (char_length(trim(team_name)) between 2 and 60),
  bio                 text not null default ''
                      check (char_length(bio) <= 160),
  storage_used_bytes  bigint not null default 0
                      check (storage_used_bytes >= 0),
  storage_limit_bytes bigint not null default 5368709120
                      check (storage_limit_bytes > 0),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create unique index if not exists developer_profiles_name_unique
  on public.developer_profiles (lower(developer_name));

create or replace function public.touch_developer_profile()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists developer_profiles_touch on public.developer_profiles;
create trigger developer_profiles_touch
  before update on public.developer_profiles
  for each row execute function public.touch_developer_profile();

create or replace function public.protect_developer_storage()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if coalesce(current_setting('forgevyn.internal', true), '') = 'on'
     or coalesce(current_setting('request.jwt.claim.role', true), '')
        not in ('anon', 'authenticated') then
    return new;
  end if;

  if tg_op = 'INSERT' then
    new.storage_used_bytes  := 0;
    new.storage_limit_bytes := 5368709120;
  else
    new.storage_used_bytes  := old.storage_used_bytes;
    new.storage_limit_bytes := old.storage_limit_bytes;
    new.created_at          := old.created_at;
  end if;

  return new;
end;
$$;

drop trigger if exists developer_profiles_protect on public.developer_profiles;
create trigger developer_profiles_protect
  before insert or update on public.developer_profiles
  for each row execute function public.protect_developer_storage();

alter table public.developer_profiles enable row level security;

drop policy if exists "developer_profiles_public_read" on public.developer_profiles;
drop policy if exists "developer_profiles_insert_own"  on public.developer_profiles;
drop policy if exists "developer_profiles_update_own"  on public.developer_profiles;

create policy "developer_profiles_public_read"
  on public.developer_profiles for select
  to anon, authenticated
  using (true);

create policy "developer_profiles_insert_own"
  on public.developer_profiles for insert
  to authenticated
  with check (auth.uid() = id);

create policy "developer_profiles_update_own"
  on public.developer_profiles for update
  to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

grant select         on public.developer_profiles to anon, authenticated;
grant insert, update on public.developer_profiles to authenticated;


-- ---------------------------------------------------------------------------
-- 10. FEED REACTIONS  (likes & saves — Discovery Feed)
--     Also available as a standalone one-time script:
--     supabase/game-likes-saves.sql
-- ---------------------------------------------------------------------------
create table if not exists public.game_likes (
  user_id    uuid not null references public.profiles (id) on delete cascade,
  game_id    uuid not null references public.games (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, game_id)
);

create table if not exists public.saved_games (
  user_id    uuid not null references public.profiles (id) on delete cascade,
  game_id    uuid not null references public.games (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, game_id)
);

create index if not exists game_likes_game_idx
  on public.game_likes (game_id);

create index if not exists saved_games_game_idx
  on public.saved_games (game_id);

create index if not exists saved_games_user_idx
  on public.saved_games (user_id, created_at desc);

-- Keep games.likes_count / games.saves_count accurate automatically.
create or replace function public.sync_game_reaction_count()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  target_game uuid;
  delta       integer;
begin
  if tg_op = 'INSERT' then
    target_game := new.game_id;
    delta := 1;
  else
    target_game := old.game_id;
    delta := -1;
  end if;

  perform set_config('forgevyn.internal', 'on', true);

  if tg_table_name = 'game_likes' then
    update public.games
       set likes_count = greatest(likes_count + delta, 0)
     where id = target_game;
  else
    update public.games
       set saves_count = greatest(saves_count + delta, 0)
     where id = target_game;
  end if;

  perform set_config('forgevyn.internal', 'off', true);
  return null;
end;
$$;

drop trigger if exists game_likes_sync_count on public.game_likes;
create trigger game_likes_sync_count
  after insert or delete on public.game_likes
  for each row execute function public.sync_game_reaction_count();

drop trigger if exists saved_games_sync_count on public.saved_games;
create trigger saved_games_sync_count
  after insert or delete on public.saved_games
  for each row execute function public.sync_game_reaction_count();

-- Creators can edit games but never fake the public reaction counters.
create or replace function public.protect_game_counters()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if coalesce(current_setting('forgevyn.internal', true), '') = 'on'
     or coalesce(current_setting('request.jwt.claim.role', true), '')
        not in ('anon', 'authenticated') then
    return new;
  end if;

  if tg_op = 'INSERT' then
    new.likes_count := 0;
    new.saves_count := 0;
  else
    new.likes_count := old.likes_count;
    new.saves_count := old.saves_count;
  end if;

  return new;
end;
$$;

drop trigger if exists games_protect_counters on public.games;
create trigger games_protect_counters
  before insert or update on public.games
  for each row execute function public.protect_game_counters();

alter table public.game_likes  enable row level security;
alter table public.saved_games enable row level security;

drop policy if exists "game_likes_read_own"   on public.game_likes;
drop policy if exists "game_likes_insert_own" on public.game_likes;
drop policy if exists "game_likes_delete_own" on public.game_likes;
drop policy if exists "saved_games_read_own"   on public.saved_games;
drop policy if exists "saved_games_insert_own" on public.saved_games;
drop policy if exists "saved_games_delete_own" on public.saved_games;

create policy "game_likes_read_own"
  on public.game_likes for select
  to authenticated
  using (auth.uid() = user_id);

create policy "game_likes_insert_own"
  on public.game_likes for insert
  to authenticated
  with check (
    auth.uid() = user_id
    and exists (
      select 1 from public.games g
      where g.id = game_id
        and (g.is_published or g.creator_id = auth.uid())
    )
  );

create policy "game_likes_delete_own"
  on public.game_likes for delete
  to authenticated
  using (auth.uid() = user_id);

create policy "saved_games_read_own"
  on public.saved_games for select
  to authenticated
  using (auth.uid() = user_id);

create policy "saved_games_insert_own"
  on public.saved_games for insert
  to authenticated
  with check (
    auth.uid() = user_id
    and exists (
      select 1 from public.games g
      where g.id = game_id
        and (g.is_published or g.creator_id = auth.uid())
    )
  );

create policy "saved_games_delete_own"
  on public.saved_games for delete
  to authenticated
  using (auth.uid() = user_id);

grant select, insert, delete on public.game_likes  to authenticated;
grant select, insert, delete on public.saved_games to authenticated;


-- ---------------------------------------------------------------------------
-- 11. STORAGE QUOTA  (5 GB per developer)
--     Standalone one-time script: supabase/storage-quota.sql
-- ---------------------------------------------------------------------------

-- Existing projects created before the quota need the generated column added.
alter table public.developer_profiles
  add column if not exists storage_used_bytes bigint not null default 0
    check (storage_used_bytes >= 0),
  add column if not exists storage_limit_bytes bigint not null default 5368709120
    check (storage_limit_bytes > 0);

alter table public.games
  add column if not exists asset_bytes bigint not null default 0
  check (asset_bytes >= 0);

alter table public.games
  add column if not exists storage_bytes bigint
  generated always as (
    coalesce(octet_length(game_code), 0)::bigint
    + case
        when thumbnail_url like 'data:%'
          then coalesce(octet_length(thumbnail_url), 0)::bigint
        else 0::bigint
      end
    + greatest(asset_bytes, 0)
  ) stored;

create or replace function public.format_storage_size(p_bytes bigint)
returns text
language sql
immutable
as $$
  select case
    when p_bytes >= 1099511627776 then round(p_bytes::numeric / 1099511627776, 2)::text || ' TB'
    when p_bytes >= 1073741824    then round(p_bytes::numeric / 1073741824, 2)::text || ' GB'
    when p_bytes >= 1048576       then round(p_bytes::numeric / 1048576, 1)::text || ' MB'
    when p_bytes >= 1024          then round(p_bytes::numeric / 1024, 1)::text || ' KB'
    else p_bytes::text || ' bytes'
  end;
$$;

select set_config('forgevyn.internal', 'on', true);

update public.developer_profiles
   set storage_limit_bytes = 5368709120
 where storage_limit_bytes < 5368709120;

update public.developer_profiles
   set storage_used_bytes = 0;

update public.developer_profiles dp
   set storage_used_bytes = coalesce((
     select sum(g.storage_bytes)::bigint
     from public.games g
     where g.creator_id = dp.id
   ), 0);

select set_config('forgevyn.internal', 'off', true);

create or replace function public.enforce_game_storage_quota()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  target_id   uuid;
  old_bytes   bigint := 0;
  new_bytes   bigint := 0;
  delta       bigint := 0;
  used_bytes  bigint;
  limit_bytes bigint;
  remaining   bigint;
begin
  if tg_op in ('UPDATE', 'DELETE') then
    old_bytes := coalesce(old.storage_bytes, 0);
  end if;

  if tg_op in ('INSERT', 'UPDATE') then
    new_bytes := coalesce(new.storage_bytes, 0);
  end if;

  if tg_op = 'INSERT' then
    target_id := new.creator_id;
    delta := new_bytes;
  elsif tg_op = 'DELETE' then
    target_id := old.creator_id;
    delta := -old_bytes;
  elsif new.creator_id is distinct from old.creator_id then
    perform set_config('forgevyn.internal', 'on', true);
    update public.developer_profiles
       set storage_used_bytes = greatest(storage_used_bytes - old_bytes, 0)
     where id = old.creator_id;
    perform set_config('forgevyn.internal', 'off', true);

    target_id := new.creator_id;
    delta := new_bytes;
  else
    target_id := new.creator_id;
    delta := new_bytes - old_bytes;
  end if;

  select storage_used_bytes, storage_limit_bytes
    into used_bytes, limit_bytes
    from public.developer_profiles
   where id = target_id
   for update;

  if not found then
    raise exception 'Create your developer profile before publishing games.';
  end if;

  if used_bytes + delta > limit_bytes then
    remaining := greatest(limit_bytes - used_bytes, 0);
    raise exception 'Storage limit exceeded. You have % of % remaining.',
      public.format_storage_size(remaining),
      public.format_storage_size(limit_bytes)
      using errcode = '54000';
  end if;

  if delta <> 0 then
    perform set_config('forgevyn.internal', 'on', true);
    update public.developer_profiles
       set storage_used_bytes = greatest(used_bytes + delta, 0)
     where id = target_id;
    perform set_config('forgevyn.internal', 'off', true);
  end if;

  return null;
end;
$$;

drop trigger if exists games_storage_quota on public.games;
create trigger games_storage_quota
  after insert or delete or update of game_code, thumbnail_url, asset_bytes, creator_id
  on public.games
  for each row execute function public.enforce_game_storage_quota();


-- ---------------------------------------------------------------------------
-- 12. GAME CRASH LOGS + GAME REPORTS
--     Standalone one-time script: supabase/game-reports-crash-logs.sql
-- ---------------------------------------------------------------------------
create table if not exists public.game_crash_logs (
  id            uuid primary key default gen_random_uuid(),
  game_id       uuid not null references public.games (id) on delete cascade,
  user_id       uuid references public.profiles (id) on delete set null,
  error_message text not null
                check (char_length(error_message) between 1 and 2000),
  stack_trace   text
                check (stack_trace is null or char_length(stack_trace) <= 8000),
  created_at    timestamptz not null default now()
);

create index if not exists game_crash_logs_game_idx
  on public.game_crash_logs (game_id, created_at desc);

alter table public.game_crash_logs enable row level security;

revoke all on public.game_crash_logs from anon, authenticated;
grant insert on public.game_crash_logs to anon, authenticated;

drop policy if exists "game_crash_logs_insert_any" on public.game_crash_logs;
create policy "game_crash_logs_insert_any"
  on public.game_crash_logs for insert
  to anon, authenticated
  with check (user_id is null or user_id = auth.uid());

create table if not exists public.game_reports (
  id          uuid primary key default gen_random_uuid(),
  game_id     uuid not null references public.games (id) on delete cascade,
  reporter_id uuid references public.profiles (id) on delete set null,
  reason      text not null
              check (reason in ('broken', 'inappropriate', 'spam', 'other')),
  details     text not null default ''
              check (char_length(details) <= 1000),
  status      text not null default 'open'
              check (status in ('open', 'reviewing', 'resolved', 'dismissed')),
  created_at  timestamptz not null default now()
);

create index if not exists game_reports_status_idx
  on public.game_reports (status, created_at desc);

create index if not exists game_reports_game_idx
  on public.game_reports (game_id, created_at desc);

alter table public.game_reports enable row level security;

revoke all on public.game_reports from anon, authenticated;
grant select, insert on public.game_reports to authenticated;

drop policy if exists "game_reports_insert_own" on public.game_reports;
create policy "game_reports_insert_own"
  on public.game_reports for insert
  to authenticated
  with check (reporter_id = auth.uid() and status = 'open');

drop policy if exists "game_reports_read_own" on public.game_reports;
create policy "game_reports_read_own"
  on public.game_reports for select
  to authenticated
  using (reporter_id = auth.uid());


-- ---------------------------------------------------------------------------
-- 13. MODERATION  (reports inbox, game bans, developer email warnings)
--     Standalone one-time script: supabase/moderation.sql
-- ---------------------------------------------------------------------------
create table if not exists public.moderators (
  user_id    uuid primary key references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.moderators enable row level security;
revoke all on public.moderators from anon, authenticated;

create or replace function public.is_moderator()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from public.moderators
     where user_id = auth.uid()
  );
$$;

revoke all on function public.is_moderator() from public;
grant execute on function public.is_moderator() to anon, authenticated;

alter table public.games
  add column if not exists is_banned boolean not null default false;

alter table public.games
  add column if not exists banned_at timestamptz;

alter table public.games
  add column if not exists banned_reason text not null default '';

do $$
begin
  if not exists (
    select 1
      from pg_constraint
     where conname = 'games_banned_reason_length'
       and conrelid = 'public.games'::regclass
  ) then
    alter table public.games
      add constraint games_banned_reason_length
      check (char_length(banned_reason) <= 1000);
  end if;
end;
$$;

create index if not exists games_banned_idx
  on public.games (created_at desc) where is_banned;

create index if not exists games_feed_active_idx
  on public.games (created_at desc) where is_published and not is_banned;

-- Moderators can see every game, including drafts and banned games.
drop policy if exists "games_read_moderator" on public.games;
create policy "games_read_moderator"
  on public.games for select
  to authenticated
  using (public.is_moderator());

-- Banned games disappear from the public feed. Their creator can still see
-- them, and moderators can still review/restore them.
drop policy if exists "games_hide_banned" on public.games;
create policy "games_hide_banned"
  on public.games
  as restrictive
  for select
  to anon, authenticated
  using (
    not is_banned
    or creator_id = auth.uid()
    or public.is_moderator()
  );

-- Moderators can ban or restore any game.
drop policy if exists "games_update_moderator" on public.games;
create policy "games_update_moderator"
  on public.games for update
  to authenticated
  using (public.is_moderator())
  with check (public.is_moderator());

-- Moderators can read every report and move it through the workflow.
grant update on public.game_reports to authenticated;

drop policy if exists "game_reports_read_moderator" on public.game_reports;
create policy "game_reports_read_moderator"
  on public.game_reports for select
  to authenticated
  using (public.is_moderator());

drop policy if exists "game_reports_update_moderator" on public.game_reports;
create policy "game_reports_update_moderator"
  on public.game_reports for update
  to authenticated
  using (public.is_moderator())
  with check (public.is_moderator());

create table if not exists public.moderation_actions (
  id            uuid primary key default gen_random_uuid(),
  moderator_id  uuid references public.profiles (id) on delete set null,
  game_id       uuid references public.games (id) on delete set null,
  report_id     uuid references public.game_reports (id) on delete set null,
  action        text not null
                check (action in (
                  'ban', 'unban', 'warn',
                  'reviewing', 'resolved', 'dismissed'
                )),
  note          text not null default ''
                check (char_length(note) <= 4000),
  email_sent    boolean not null default false,
  created_at    timestamptz not null default now()
);

create index if not exists moderation_actions_created_idx
  on public.moderation_actions (created_at desc);

create index if not exists moderation_actions_game_idx
  on public.moderation_actions (game_id, created_at desc);

alter table public.moderation_actions enable row level security;

revoke all on public.moderation_actions from anon, authenticated;
grant select, insert on public.moderation_actions to authenticated;

drop policy if exists "moderation_actions_read_moderator" on public.moderation_actions;
create policy "moderation_actions_read_moderator"
  on public.moderation_actions for select
  to authenticated
  using (public.is_moderator());

drop policy if exists "moderation_actions_insert_moderator" on public.moderation_actions;
create policy "moderation_actions_insert_moderator"
  on public.moderation_actions for insert
  to authenticated
  with check (public.is_moderator() and moderator_id = auth.uid());

create or replace function public.get_moderator_target_email(target_user_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  result text;
begin
  if not public.is_moderator() then
    raise exception 'Moderator access required.' using errcode = '42501';
  end if;

  select email into result
    from auth.users
   where id = target_user_id;

  return result;
end;
$$;

revoke all on function public.get_moderator_target_email(uuid) from public;
grant execute on function public.get_moderator_target_email(uuid) to authenticated;

insert into public.moderators (user_id)
select id
  from public.profiles
 where lower(username) = lower('khuzaima_the_builder')
on conflict (user_id) do nothing;


-- ---------------------------------------------------------------------------
-- 14. REMOTE MCP  (external AI clients — deploy/update 9:16 games)
--     Also available as a standalone one-time script: supabase/mcp.sql
-- ---------------------------------------------------------------------------

alter table public.games
  add column if not exists bundle_path text not null default '',
  add column if not exists version integer not null default 1,
  add column if not exists updated_at timestamptz not null default now();

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'games_version_positive'
       and conrelid = 'public.games'::regclass
  ) then
    alter table public.games
      add constraint games_version_positive check (version > 0);
  end if;
end;
$$;

update public.games
   set aspect_ratio = '9:16'
 where aspect_ratio is distinct from '9:16';

alter table public.games alter column aspect_ratio set default '9:16';

do $$
begin
  if exists (
    select 1 from pg_constraint
     where conname = 'games_aspect_ratio_check'
       and conrelid = 'public.games'::regclass
  ) then
    alter table public.games drop constraint games_aspect_ratio_check;
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'games_aspect_ratio_vertical'
       and conrelid = 'public.games'::regclass
  ) then
    alter table public.games
      add constraint games_aspect_ratio_vertical check (aspect_ratio = '9:16');
  end if;
end;
$$;

create or replace function public.touch_game()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists games_touch on public.games;
create trigger games_touch
  before update on public.games
  for each row execute function public.touch_game();

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'developer_profiles_storage_within_limit'
       and conrelid = 'public.developer_profiles'::regclass
  ) then
    alter table public.developer_profiles
      add constraint developer_profiles_storage_within_limit
      check (storage_used_bytes <= storage_limit_bytes);
  end if;
end;
$$;

insert into storage.buckets (id, name, public)
values ('game-bundles', 'game-bundles', false)
on conflict (id) do nothing;

create table if not exists public.mcp_tokens (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references public.developer_profiles (id) on delete cascade,
  token_hash   text not null unique,
  label        text not null
               check (char_length(trim(label)) between 1 and 80),
  created_at   timestamptz not null default now(),
  last_used_at timestamptz
);

create index if not exists mcp_tokens_user_idx
  on public.mcp_tokens (user_id, created_at desc);

alter table public.mcp_tokens enable row level security;

revoke all on public.mcp_tokens from anon, authenticated;
grant select, insert, delete on public.mcp_tokens to authenticated;

drop policy if exists "mcp_tokens_select_own" on public.mcp_tokens;
create policy "mcp_tokens_select_own"
  on public.mcp_tokens for select
  to authenticated
  using (user_id = auth.uid());

drop policy if exists "mcp_tokens_insert_own" on public.mcp_tokens;
create policy "mcp_tokens_insert_own"
  on public.mcp_tokens for insert
  to authenticated
  with check (user_id = auth.uid());

drop policy if exists "mcp_tokens_delete_own" on public.mcp_tokens;
create policy "mcp_tokens_delete_own"
  on public.mcp_tokens for delete
  to authenticated
  using (user_id = auth.uid());

create or replace function public.mcp_authenticate(p_token_hash text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  result jsonb;
begin
  if p_token_hash is null or char_length(p_token_hash) <> 64 then
    return null;
  end if;

  select jsonb_build_object(
    'userId', t.user_id,
    'developerName', dp.developer_name,
    'teamName', dp.team_name,
    'storageUsedBytes', dp.storage_used_bytes,
    'storageLimitBytes', dp.storage_limit_bytes,
    'remainingBytes', greatest(dp.storage_limit_bytes - dp.storage_used_bytes, 0)
  )
    into result
    from public.mcp_tokens t
    join public.developer_profiles dp on dp.id = t.user_id
   where t.token_hash = lower(p_token_hash);

  if result is null then
    return null;
  end if;

  update public.mcp_tokens
     set last_used_at = now()
   where token_hash = lower(p_token_hash);

  return result;
end;
$$;

revoke all on function public.mcp_authenticate(text) from public;
grant execute on function public.mcp_authenticate(text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 15. OAUTH 2.1 for Gemini / Connected Apps
--     Also available as a standalone one-time script:
--     supabase/mcp-oauth.sql
-- ---------------------------------------------------------------------------

create table if not exists public.mcp_oauth_clients (
  client_id                  text primary key,
  client_name                text not null default '',
  redirect_uris              text[] not null,
  token_endpoint_auth_method text not null default 'none',
  client_secret_hash         text,
  created_at                 timestamptz not null default now()
);

create table if not exists public.mcp_oauth_codes (
  code_hash      text primary key,
  client_id      text not null references public.mcp_oauth_clients (client_id) on delete cascade,
  user_id        uuid not null references public.developer_profiles (id) on delete cascade,
  redirect_uri   text not null,
  code_challenge text not null,
  resource       text not null,
  scope          text not null default '',
  expires_at     timestamptz not null default (now() + interval '5 minutes'),
  used_at        timestamptz
);

create table if not exists public.mcp_oauth_tokens (
  access_token_hash  text primary key,
  refresh_token_hash text unique,
  user_id            uuid not null references public.developer_profiles (id) on delete cascade,
  client_id          text not null references public.mcp_oauth_clients (client_id) on delete cascade,
  resource           text not null,
  scope              text not null default '',
  expires_at         timestamptz not null,
  created_at         timestamptz not null default now(),
  revoked_at         timestamptz
);

create index if not exists mcp_oauth_codes_expires_idx
  on public.mcp_oauth_codes (expires_at);

create index if not exists mcp_oauth_tokens_user_idx
  on public.mcp_oauth_tokens (user_id, created_at desc);

alter table public.mcp_oauth_clients enable row level security;
alter table public.mcp_oauth_codes enable row level security;
alter table public.mcp_oauth_tokens enable row level security;

revoke all on public.mcp_oauth_clients from anon, authenticated;
revoke all on public.mcp_oauth_codes from anon, authenticated;
revoke all on public.mcp_oauth_tokens from anon, authenticated;

create or replace function public.mcp_oauth_redirect_matches(
  p_allowed text[],
  p_redirect text
)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from unnest(coalesce(p_allowed, '{}'::text[])) as allowed
     where p_redirect = allowed
        or (allowed like '%*' and p_redirect like replace(allowed, '*', '%'))
  );
$$;

revoke all on function public.mcp_oauth_redirect_matches(text[], text) from public;
grant execute on function public.mcp_oauth_redirect_matches(text[], text) to anon, authenticated;

create or replace function public.mcp_oauth_validate_resource(p_resource text)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select p_resource in (
    'https://forgevyn.com/api/mcp',
    'https://forgevyn.com/api/mcp/',
    'http://localhost:3000/api/mcp',
    'http://127.0.0.1:3000/api/mcp'
  );
$$;

revoke all on function public.mcp_oauth_validate_resource(text) from public;
grant execute on function public.mcp_oauth_validate_resource(text) to anon, authenticated;

create or replace function public.mcp_oauth_new_secret()
returns text
language sql
volatile
set search_path = public, pg_temp
as $$
  select replace(gen_random_uuid()::text, '-', '')
      || replace(gen_random_uuid()::text, '-', '');
$$;

revoke all on function public.mcp_oauth_new_secret() from public;

create or replace function public.mcp_oauth_register_client(
  p_redirect_uris text[],
  p_client_name text default '',
  p_token_endpoint_auth_method text default 'none'
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_client_id     text;
  v_client_secret text;
  v_uri           text;
begin
  if coalesce(array_length(p_redirect_uris, 1), 0) = 0 then
    raise exception 'At least one redirect_uri is required.' using errcode = '22023';
  end if;

  if array_length(p_redirect_uris, 1) > 10 then
    raise exception 'Too many redirect URIs (maximum 10).' using errcode = '22023';
  end if;

  foreach v_uri in array p_redirect_uris loop
    if v_uri is null
       or char_length(v_uri) > 2000
       or (v_uri not like 'https://%' and v_uri not like 'http://localhost:%' and v_uri not like 'http://127.0.0.1:%') then
      raise exception 'Invalid redirect URI: %. Use HTTPS or localhost.', coalesce(v_uri, 'null') using errcode = '22023';
    end if;
  end loop;

  v_client_id := 'fv_oauth_' || public.mcp_oauth_new_secret();
  v_client_secret := public.mcp_oauth_new_secret();

  insert into public.mcp_oauth_clients (
    client_id,
    client_name,
    redirect_uris,
    token_endpoint_auth_method,
    client_secret_hash
  ) values (
    v_client_id,
    left(coalesce(nullif(trim(p_client_name), ''), 'MCP client'), 120),
    p_redirect_uris,
    case
      when p_token_endpoint_auth_method in ('none', 'client_secret_post', 'client_secret_basic')
        then p_token_endpoint_auth_method
      else 'none'
    end,
    encode(sha256(convert_to(v_client_secret, 'UTF8')), 'hex')
  );

  return jsonb_build_object(
    'client_id', v_client_id,
    'client_secret', v_client_secret,
    'client_name', left(coalesce(nullif(trim(p_client_name), ''), 'MCP client'), 120),
    'redirect_uris', to_jsonb(p_redirect_uris),
    'token_endpoint_auth_method', p_token_endpoint_auth_method,
    'grant_types', to_jsonb(array['authorization_code', 'refresh_token']),
    'response_types', to_jsonb(array['code'])
  );
end;
$$;

revoke all on function public.mcp_oauth_register_client(text[], text, text) from public;
grant execute on function public.mcp_oauth_register_client(text[], text, text) to anon, authenticated;

create or replace function public.mcp_oauth_create_code(
  p_client_id text,
  p_redirect_uri text,
  p_code_challenge text,
  p_resource text,
  p_scope text default ''
)
returns text
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_client  public.mcp_oauth_clients%rowtype;
  v_code    text;
  v_scope   text;
begin
  if v_user_id is null then
    raise exception 'Sign in to ForgeVyn first.' using errcode = '42501';
  end if;

  if not public.mcp_oauth_validate_resource(p_resource) then
    raise exception 'Invalid OAuth resource.' using errcode = '22023';
  end if;

  if char_length(coalesce(p_code_challenge, '')) < 40
     or char_length(p_code_challenge) > 128 then
    raise exception 'Invalid PKCE code challenge.' using errcode = '22023';
  end if;

  select * into v_client
    from public.mcp_oauth_clients
   where client_id = p_client_id;

  if not found then
    raise exception 'Unknown OAuth client.' using errcode = '22023';
  end if;

  if not public.mcp_oauth_redirect_matches(v_client.redirect_uris, p_redirect_uri) then
    raise exception 'redirect_uri is not registered for this client.' using errcode = '22023';
  end if;

  if not exists (select 1 from public.developer_profiles where id = v_user_id) then
    raise exception 'A developer account is required.' using errcode = '42501';
  end if;

  v_code := public.mcp_oauth_new_secret();

  if nullif(trim(coalesce(p_scope, '')), '') is not null then
    v_scope := left(trim(p_scope), 200);
  else
    v_scope := 'mcp.read mcp.deploy';
  end if;

  insert into public.mcp_oauth_codes (
    code_hash,
    client_id,
    user_id,
    redirect_uri,
    code_challenge,
    resource,
    scope
  ) values (
    encode(sha256(convert_to(v_code, 'UTF8')), 'hex'),
    p_client_id,
    v_user_id,
    p_redirect_uri,
    p_code_challenge,
    p_resource,
    v_scope
  );

  return v_code;
end;
$$;

revoke all on function public.mcp_oauth_create_code(text, text, text, text, text) from public;
grant execute on function public.mcp_oauth_create_code(text, text, text, text, text) to authenticated;

create or replace function public.mcp_oauth_exchange_code(
  p_code_hash text,
  p_client_id text,
  p_redirect_uri text,
  p_resource text,
  p_code_challenge text,
  p_client_secret text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_client  public.mcp_oauth_clients%rowtype;
  v_code    public.mcp_oauth_codes%rowtype;
  v_access  text;
  v_refresh text;
begin
  select * into v_client
    from public.mcp_oauth_clients
   where client_id = p_client_id;

  if not found then
    return null;
  end if;

  if v_client.token_endpoint_auth_method <> 'none' then
    if p_client_secret is null
       or encode(sha256(convert_to(p_client_secret, 'UTF8')), 'hex') is distinct from v_client.client_secret_hash then
      return null;
    end if;
  end if;

  update public.mcp_oauth_codes
     set used_at = now()
   where code_hash = p_code_hash
     and client_id = p_client_id
     and redirect_uri = p_redirect_uri
     and resource = p_resource
     and code_challenge = p_code_challenge
     and used_at is null
     and expires_at > now()
  returning * into v_code;

  if not found then
    return null;
  end if;

  v_access := public.mcp_oauth_new_secret();
  v_refresh := public.mcp_oauth_new_secret();

  insert into public.mcp_oauth_tokens (
    access_token_hash,
    refresh_token_hash,
    user_id,
    client_id,
    resource,
    scope,
    expires_at
  ) values (
    encode(sha256(convert_to(v_access, 'UTF8')), 'hex'),
    encode(sha256(convert_to(v_refresh, 'UTF8')), 'hex'),
    v_code.user_id,
    p_client_id,
    p_resource,
    v_code.scope,
    now() + interval '7 days'
  );

  return jsonb_build_object(
    'access_token', v_access,
    'refresh_token', v_refresh,
    'token_type', 'Bearer',
    'expires_in', 604800,
    'scope', v_code.scope,
    'resource', p_resource
  );
end;
$$;

revoke all on function public.mcp_oauth_exchange_code(text, text, text, text, text, text) from public;
grant execute on function public.mcp_oauth_exchange_code(text, text, text, text, text, text) to anon, authenticated;

create or replace function public.mcp_oauth_authenticate(
  p_token_hash text,
  p_resource text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  result jsonb;
begin
  if not public.mcp_oauth_validate_resource(p_resource) then
    return null;
  end if;

  select jsonb_build_object(
    'userId', t.user_id,
    'developerName', dp.developer_name,
    'teamName', dp.team_name,
    'storageUsedBytes', dp.storage_used_bytes,
    'storageLimitBytes', dp.storage_limit_bytes,
    'remainingBytes', greatest(dp.storage_limit_bytes - dp.storage_used_bytes, 0),
    'scope', t.scope
  )
    into result
    from public.mcp_oauth_tokens t
    join public.developer_profiles dp on dp.id = t.user_id
   where t.access_token_hash = p_token_hash
     and t.resource = p_resource
     and t.revoked_at is null
     and t.expires_at > now();

  return result;
end;
$$;

revoke all on function public.mcp_oauth_authenticate(text, text) from public;
grant execute on function public.mcp_oauth_authenticate(text, text) to anon, authenticated;

create or replace function public.mcp_oauth_refresh(
  p_refresh_token_hash text,
  p_client_id text,
  p_resource text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_token  public.mcp_oauth_tokens%rowtype;
  v_access text;
begin
  if not public.mcp_oauth_validate_resource(p_resource) then
    return null;
  end if;

  select * into v_token
    from public.mcp_oauth_tokens
   where refresh_token_hash = p_refresh_token_hash
     and client_id = p_client_id
     and resource = p_resource
     and revoked_at is null
   for update;

  if not found then
    return null;
  end if;

  v_access := public.mcp_oauth_new_secret();

  update public.mcp_oauth_tokens
     set access_token_hash = encode(sha256(convert_to(v_access, 'UTF8')), 'hex'),
         expires_at = now() + interval '7 days'
   where refresh_token_hash = p_refresh_token_hash;

  return jsonb_build_object(
    'access_token', v_access,
    'refresh_token', null,
    'token_type', 'Bearer',
    'expires_in', 604800,
    'scope', v_token.scope,
    'resource', p_resource
  );
end;
$$;

revoke all on function public.mcp_oauth_refresh(text, text, text) from public;
grant execute on function public.mcp_oauth_refresh(text, text, text) to anon, authenticated;

create or replace function public.mcp_oauth_revoke(p_token_hash text)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
begin
  update public.mcp_oauth_tokens
     set revoked_at = now()
   where access_token_hash = p_token_hash
      or refresh_token_hash = p_token_hash;
end;
$$;

revoke all on function public.mcp_oauth_revoke(text) from public;
grant execute on function public.mcp_oauth_revoke(text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 16. STUDIO LIBRARY, EARNINGS LEDGER + CLICKBAIT REPORTS
--     Also available as a standalone one-time script:
--     supabase/studio-library-earnings.sql
-- ---------------------------------------------------------------------------

alter table public.games
  add column if not exists status text not null default 'draft'
    check (status in ('draft', 'published', 'banned')),
  add column if not exists thumbnail_path text not null default '';

create or replace function public.sync_game_status()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    if new.status = 'banned' then
      new.is_banned := true;
      new.is_published := false;
    elsif new.status = 'published' then
      new.is_banned := false;
      new.is_published := true;
    else
      new.is_banned := false;
      new.is_published := false;
    end if;
  elsif new.status is distinct from old.status then
    if new.status = 'banned' then
      new.is_banned := true;
      new.is_published := false;
    elsif new.status = 'published' then
      new.is_banned := false;
      new.is_published := true;
    else
      new.is_banned := false;
      new.is_published := false;
    end if;
  elsif new.is_banned is distinct from old.is_banned then
    if new.is_banned then
      new.status := 'banned';
      new.is_published := false;
    else
      new.status := 'published';
      new.is_published := true;
    end if;
  elsif new.is_published is distinct from old.is_published then
    if new.is_published then
      new.status := 'published';
      new.is_banned := false;
    else
      new.status := 'draft';
      new.is_banned := false;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists games_sync_status on public.games;
create trigger games_sync_status
  before insert or update of status, is_banned, is_published
  on public.games
  for each row execute function public.sync_game_status();

drop policy if exists "games_lock_banned_update" on public.games;
create policy "games_lock_banned_update"
  on public.games
  as restrictive
  for update
  to anon, authenticated
  using (status <> 'banned' or public.is_moderator());

drop policy if exists "games_lock_banned_delete" on public.games;
create policy "games_lock_banned_delete"
  on public.games
  as restrictive
  for delete
  to anon, authenticated
  using (status <> 'banned' or public.is_moderator());

do $$
declare
  v_constraint record;
begin
  for v_constraint in
    select conname
      from pg_constraint
     where conrelid = 'public.game_reports'::regclass
       and contype = 'c'
       and pg_get_constraintdef(oid) ilike '%reason%'
  loop
    execute format('alter table public.game_reports drop constraint %I', v_constraint.conname);
  end loop;

  if not exists (
    select 1 from pg_constraint
     where conname = 'game_reports_reason_valid'
       and conrelid = 'public.game_reports'::regclass
  ) then
    alter table public.game_reports
      add constraint game_reports_reason_valid
      check (reason in ('broken', 'inappropriate', 'spam', 'clickbait', 'other'));
  end if;
end;
$$;

alter table public.developer_profiles
  add column if not exists monetization_status text not null default 'pending'
    check (monetization_status in ('pending', 'requested', 'approved', 'rejected'));

create table if not exists public.game_play_sessions (
  game_id           uuid not null references public.games (id) on delete cascade,
  session_id        text not null,
  last_active_seconds integer not null default 0 check (last_active_seconds >= 0),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  primary key (game_id, session_id)
);

create table if not exists public.game_play_stats (
  game_id            uuid primary key references public.games (id) on delete cascade,
  creator_id         uuid not null references public.profiles (id) on delete cascade,
  plays              bigint not null default 0 check (plays >= 0),
  active_play_seconds bigint not null default 0 check (active_play_seconds >= 0),
  updated_at         timestamptz not null default now()
);

create table if not exists public.ad_events (
  id               uuid primary key default gen_random_uuid(),
  kind             text not null check (kind in ('feed_card', 'revive', 'reward')),
  game_id          uuid references public.games (id) on delete cascade,
  creator_id       uuid references public.profiles (id) on delete cascade,
  group_key        text not null default '',
  group_game_ids   uuid[] not null default '{}',
  gross_amount     numeric(14,6) not null check (gross_amount >= 0),
  settled_at       timestamptz,
  created_at       timestamptz not null default now()
);

create unique index if not exists ad_events_feed_group_unique
  on public.ad_events (group_key)
  where kind = 'feed_card';

create table if not exists public.ad_revenue_ledger (
  seq           bigint generated by default as identity unique,
  id            uuid primary key default gen_random_uuid(),
  event_id      uuid not null references public.ad_events (id) on delete cascade,
  creator_id    uuid not null references public.profiles (id) on delete cascade,
  source_game_id uuid references public.games (id) on delete set null,
  kind          text not null check (kind in ('feed_card', 'revive', 'reward')),
  amount        numeric(14,6) not null check (amount >= 0),
  formula       text not null default '',
  created_at    timestamptz not null default now(),
  constraint ad_revenue_ledger_unique
    unique (event_id, creator_id, source_game_id, kind)
);

alter table public.game_play_sessions enable row level security;
alter table public.game_play_stats enable row level security;
alter table public.ad_events enable row level security;
alter table public.ad_revenue_ledger enable row level security;

revoke all on public.game_play_sessions from anon, authenticated;
revoke all on public.game_play_stats from anon, authenticated;
revoke all on public.ad_events from anon, authenticated;
revoke all on public.ad_revenue_ledger from anon, authenticated;

grant select on public.game_play_stats to authenticated;
grant select on public.ad_revenue_ledger to authenticated;

drop policy if exists "play_stats_creator_read" on public.game_play_stats;
create policy "play_stats_creator_read"
  on public.game_play_stats for select
  to authenticated
  using (creator_id = auth.uid());

drop policy if exists "ad_ledger_creator_read" on public.ad_revenue_ledger;
create policy "ad_ledger_creator_read"
  on public.ad_revenue_ledger for select
  to authenticated
  using (creator_id = auth.uid());

insert into storage.buckets (id, name, public)
values ('game-thumbnails', 'game-thumbnails', true)
on conflict (id) do nothing;

drop policy if exists "game_thumbnails_public_read" on storage.objects;
create policy "game_thumbnails_public_read"
  on storage.objects for select
  to anon, authenticated
  using (bucket_id = 'game-thumbnails');

drop policy if exists "game_thumbnails_owner_insert" on storage.objects;
create policy "game_thumbnails_owner_insert"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'game-thumbnails'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "game_thumbnails_owner_update" on storage.objects;
create policy "game_thumbnails_owner_update"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'game-thumbnails'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'game-thumbnails'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "game_thumbnails_owner_delete" on storage.objects;
create policy "game_thumbnails_owner_delete"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'game-thumbnails'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- ---------------------------------------------------------------------------
-- 5. RPC HELPER: resolve an MCP token hash to a developer id
-- ---------------------------------------------------------------------------
create or replace function public.mcp_resolve_developer(p_token_hash text)
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid;
begin
  if p_token_hash is null or char_length(p_token_hash) <> 64 then
    return null;
  end if;

  select user_id into v_user_id
    from public.mcp_tokens
   where token_hash = lower(p_token_hash)
   limit 1;

  if v_user_id is null then
    select user_id into v_user_id
      from public.mcp_oauth_tokens
     where access_token_hash = lower(p_token_hash)
       and revoked_at is null
       and expires_at > now()
     limit 1;
  end if;

  if v_user_id is null then
    return null;
  end if;

  if not exists (select 1 from public.developer_profiles where id = v_user_id) then
    return null;
  end if;

  return v_user_id;
end;
$$;

revoke all on function public.mcp_resolve_developer(text) from public;
grant execute on function public.mcp_resolve_developer(text) to anon, authenticated;


-- ---------------------------------------------------------------------------
-- 6. MCP list_games
-- ---------------------------------------------------------------------------
create or replace function public.mcp_list_games(p_token_hash text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := public.mcp_resolve_developer(p_token_hash);
  v_result  jsonb;
begin
  if v_user_id is null then
    return null;
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', g.id,
        'title', g.title,
        'status', g.status,
        'version', g.version,
        'storageBytes', g.storage_bytes,
        'updatedAt', g.updated_at
      )
      order by g.updated_at desc
    ),
    '[]'::jsonb
  )
    into v_result
    from public.games g
   where g.creator_id = v_user_id;

  return v_result;
end;
$$;

revoke all on function public.mcp_list_games(text) from public;
grant execute on function public.mcp_list_games(text) to anon, authenticated;


-- ---------------------------------------------------------------------------
-- 7. STUDIO LIBRARY RPCs
-- ---------------------------------------------------------------------------
create or replace function public.library_rename_game(
  p_game_id uuid,
  p_title text
)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_title text := nullif(trim(p_title), '');
begin
  if auth.uid() is null or not public.is_developer() then
    raise exception 'Developer access required.' using errcode = '42501';
  end if;

  if v_title is null or char_length(v_title) > 120 then
    raise exception 'Title must be 1-120 characters.' using errcode = '22023';
  end if;

  update public.games
     set title = v_title
   where id = p_game_id
     and creator_id = auth.uid()
     and status <> 'banned';

  if not found then
    raise exception 'Game not found or locked.' using errcode = '42501';
  end if;
end;
$$;

create or replace function public.library_set_thumbnail(
  p_game_id uuid,
  p_thumbnail_url text,
  p_thumbnail_path text,
  p_thumbnail_bytes bigint
)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_game public.games%rowtype;
  v_delta bigint;
  v_used bigint;
  v_limit bigint;
begin
  if auth.uid() is null or not public.is_developer() then
    raise exception 'Developer access required.' using errcode = '42501';
  end if;

  select * into v_game
    from public.games
   where id = p_game_id
     and creator_id = auth.uid()
     and status <> 'banned';

  if not found then
    raise exception 'Game not found or locked.' using errcode = '42501';
  end if;

  v_delta := greatest(coalesce(p_thumbnail_bytes, 0), 0) - coalesce(v_game.asset_bytes, 0);

  select storage_used_bytes, storage_limit_bytes
    into v_used, v_limit
    from public.developer_profiles
   where id = auth.uid();

  if v_used + v_delta > v_limit then
    raise exception 'Storage limit exceeded.' using errcode = '54000';
  end if;

  update public.games
     set thumbnail_url = p_thumbnail_url,
         thumbnail_path = coalesce(p_thumbnail_path, ''),
         asset_bytes = greatest(coalesce(p_thumbnail_bytes, 0), 0)
   where id = p_game_id
     and creator_id = auth.uid()
     and status <> 'banned';
end;
$$;

create or replace function public.library_set_published(
  p_game_id uuid,
  p_published boolean
)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_game public.games%rowtype;
begin
  if auth.uid() is null or not public.is_developer() then
    raise exception 'Developer access required.' using errcode = '42501';
  end if;

  select * into v_game
    from public.games
   where id = p_game_id
     and creator_id = auth.uid()
     and status <> 'banned';

  if not found then
    raise exception 'Game not found or locked.' using errcode = '42501';
  end if;

  if p_published and coalesce(v_game.game_code, '') = '' then
    raise exception 'This game has no playable build yet.' using errcode = '22023';
  end if;

  update public.games
     set status = case when p_published then 'published' else 'draft' end
   where id = p_game_id
     and creator_id = auth.uid()
     and status <> 'banned';
end;
$$;

create or replace function public.library_delete_game(p_game_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.is_developer() then
    raise exception 'Developer access required.' using errcode = '42501';
  end if;

  delete from public.games
   where id = p_game_id
     and creator_id = auth.uid()
     and status <> 'banned';

  if not found then
    raise exception 'Game not found or locked.' using errcode = '42501';
  end if;
end;
$$;

revoke all on function public.library_rename_game(uuid, text) from public;
revoke all on function public.library_set_thumbnail(uuid, text, text, bigint) from public;
revoke all on function public.library_set_published(uuid, boolean) from public;
revoke all on function public.library_delete_game(uuid) from public;

grant execute on function public.library_rename_game(uuid, text) to authenticated;
grant execute on function public.library_set_thumbnail(uuid, text, text, bigint) to authenticated;
grant execute on function public.library_set_published(uuid, boolean) to authenticated;
grant execute on function public.library_delete_game(uuid) to authenticated;


-- ---------------------------------------------------------------------------
-- 8. PLAY TRACKING
-- ---------------------------------------------------------------------------
create or replace function public.record_game_play(
  p_game_id uuid,
  p_session_id text,
  p_active_seconds integer
)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_game public.games%rowtype;
  v_session_id text := nullif(trim(p_session_id), '');
  v_seconds integer := greatest(coalesce(p_active_seconds, 0), 0);
  v_new boolean := false;
  v_last integer := 0;
  v_delta integer;
begin
  if v_session_id is null or char_length(v_session_id) > 100 then
    raise exception 'Invalid play session.' using errcode = '22023';
  end if;

  select * into v_game
    from public.games
   where id = p_game_id
     and status = 'published'
     and not is_banned;

  if not found then
    raise exception 'Game is not available.' using errcode = '22023';
  end if;

  insert into public.game_play_sessions (game_id, session_id, last_active_seconds)
  values (p_game_id, v_session_id, least(v_seconds, 86400))
  on conflict (game_id, session_id) do nothing
  returning true into v_new;

  if v_new is null then
    select last_active_seconds into v_last
      from public.game_play_sessions
     where game_id = p_game_id
       and session_id = v_session_id;
  end if;

  v_delta := least(greatest(v_seconds - v_last, 0), 300);

  update public.game_play_sessions
     set last_active_seconds = v_last + v_delta,
         updated_at = now()
   where game_id = p_game_id
     and session_id = v_session_id;

  insert into public.game_play_stats (game_id, creator_id, plays, active_play_seconds)
  values (
    p_game_id,
    v_game.creator_id,
    case when v_new then 1 else 0 end,
    v_delta
  )
  on conflict (game_id) do update
     set plays = public.game_play_stats.plays + case when v_new then 1 else 0 end,
         active_play_seconds = public.game_play_stats.active_play_seconds + excluded.active_play_seconds,
         updated_at = now();
end;
$$;

revoke all on function public.record_game_play(uuid, text, integer) from public;
grant execute on function public.record_game_play(uuid, text, integer) to anon, authenticated;


-- ---------------------------------------------------------------------------
-- 9. AD EVENTS + BACKEND-ONLY NUMERIC LEDGER
-- ---------------------------------------------------------------------------
create or replace function public.record_feed_ad_event(
  p_group_key text,
  p_game_ids uuid[]
)
returns boolean
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_key text := left(nullif(trim(p_group_key), ''), 200);
  v_count integer := coalesce(array_length(p_game_ids, 1), 0);
  v_event_id uuid;
begin
  if v_key is null or v_count = 0 or v_count > 6 then
    return false;
  end if;

  if exists (
    select 1
      from unnest(p_game_ids) gid
      join public.games g on g.id = gid
     where g.status <> 'published' or g.is_banned
  ) then
    return false;
  end if;

  insert into public.ad_events (kind, group_key, group_game_ids, gross_amount)
  values ('feed_card', v_key, p_game_ids, (5.0000 / 1000)::numeric(14,6))
  on conflict (group_key) where kind = 'feed_card' do nothing
  returning id into v_event_id;

  return v_event_id is not null;
end;
$$;

create or replace function public.record_ad_hook_event(
  p_game_id uuid,
  p_kind text
)
returns boolean
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_game public.games%rowtype;
  v_event_id uuid;
begin
  if p_kind not in ('revive', 'reward') then
    return false;
  end if;

  select * into v_game
    from public.games
   where id = p_game_id
     and status = 'published'
     and not is_banned;

  if not found then
    return false;
  end if;

  insert into public.ad_events (
    kind, game_id, creator_id, group_key, gross_amount
  ) values (
    p_kind,
    p_game_id,
    v_game.creator_id,
    '',
    (10.0000 / 1000)::numeric(14,6)
  )
  returning id into v_event_id;

  return v_event_id is not null;
end;
$$;

create or replace function public.request_monetization()
returns text
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_status text;
  v_plays bigint;
  v_seconds bigint;
begin
  if v_user_id is null or not public.is_developer() then
    raise exception 'Developer access required.' using errcode = '42501';
  end if;

  select monetization_status into v_status
    from public.developer_profiles
   where id = v_user_id;

  if v_status in ('approved', 'requested') then
    return v_status;
  end if;

  select
    coalesce(sum(plays), 0),
    coalesce(sum(active_play_seconds), 0)
    into v_plays, v_seconds
    from public.game_play_stats
   where creator_id = v_user_id;

  if v_plays < 10000 or v_seconds < 600000 then
    raise exception 'Need at least 10,000 plays and 10,000 minutes of play time.' using errcode = '22023';
  end if;

  perform set_config('forgevyn.internal', 'on', true);
  update public.developer_profiles
     set monetization_status = 'requested'
   where id = v_user_id;
  perform set_config('forgevyn.internal', 'off', true);

  return 'requested';
end;
$$;

create or replace function public.settle_ad_revenue()
returns integer
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_event record;
  v_row record;
  v_total numeric;
  v_pool numeric;
  v_amount numeric;
  v_start_seq bigint;
  v_count integer := 0;
begin
  select coalesce(max(seq), 0) into v_start_seq
    from public.ad_revenue_ledger;

  for v_event in
    select * from public.ad_events
     where settled_at is null
     order by created_at
       for update skip locked
  loop
    if v_event.kind = 'feed_card' then
      select coalesce(sum(s.active_play_seconds), 0) into v_total
        from unnest(v_event.group_game_ids) gid
        join public.game_play_stats s on s.game_id = gid;

      if coalesce(v_total, 0) > 0 then
        v_pool := round(v_event.gross_amount * 0.65, 6);

        for v_row in
          select g.id as game_id,
                 g.creator_id,
                 coalesce(s.active_play_seconds, 0) as seconds,
                 dp.monetization_status
            from unnest(v_event.group_game_ids) gid
            join public.games g on g.id = gid
            left join public.game_play_stats s on s.game_id = gid
            left join public.developer_profiles dp on dp.id = g.creator_id
        loop
          if v_row.monetization_status = 'approved' and v_row.seconds > 0 then
            v_amount := round(v_pool * (v_row.seconds::numeric / v_total), 6);

            insert into public.ad_revenue_ledger (
              event_id, creator_id, source_game_id, kind, amount, formula
            ) values (
              v_event.id,
              v_row.creator_id,
              v_row.game_id,
              'feed_card',
              v_amount,
              '65% feed-card pool weighted by active play_seconds across the 6-game group'
            )
            on conflict do nothing;
          end if;
        end loop;
      end if;
    elsif v_event.kind in ('revive', 'reward') then
      select g.creator_id, dp.monetization_status
        into v_row
        from public.games g
        join public.developer_profiles dp on dp.id = g.creator_id
       where g.id = v_event.game_id;

      if found and v_row.monetization_status = 'approved' then
        v_amount := round(v_event.gross_amount * 0.65, 6);

        insert into public.ad_revenue_ledger (
          event_id, creator_id, source_game_id, kind, amount, formula
        ) values (
          v_event.id,
          v_row.creator_id,
          v_event.game_id,
          v_event.kind,
          v_amount,
          '100% of the 65% creator share for this game''s rewarded ad hook'
        )
        on conflict do nothing;
      end if;
    end if;

    update public.ad_events
       set settled_at = now()
     where id = v_event.id;

    v_count := v_count + 1;
  end loop;

  if exists (select 1 from public.ad_revenue_ledger where seq > v_start_seq) then
    perform set_config('forgevyn.internal', 'on', true);

    update public.profiles p
       set balance = p.balance + x.total
      from (
        select creator_id, round(sum(amount), 2) as total
          from public.ad_revenue_ledger
         where seq > v_start_seq
         group by creator_id
      ) x
     where p.id = x.creator_id;

    perform set_config('forgevyn.internal', 'off', true);
  end if;

  return v_count;
end;
$$;

revoke all on function public.record_feed_ad_event(text, uuid[]) from public;
revoke all on function public.record_ad_hook_event(uuid, text) from public;
revoke all on function public.request_monetization() from public;
revoke all on function public.settle_ad_revenue() from public;

grant execute on function public.record_feed_ad_event(text, uuid[]) to anon, authenticated;
grant execute on function public.record_ad_hook_event(uuid, text) to anon, authenticated;
grant execute on function public.request_monetization() to authenticated;
grant execute on function public.settle_ad_revenue() to authenticated;


-- ---------------------------------------------------------------------------
-- 17. NOTIFICATIONS + GAME COMMENTS
--     Standalone one-time script: supabase/notifications.sql
-- ---------------------------------------------------------------------------

create table if not exists public.notifications (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.profiles (id) on delete cascade,
  actor_id   uuid references public.profiles (id) on delete set null,
  type       text not null check (char_length(trim(type)) between 1 and 60),
  title      text not null check (char_length(trim(title)) between 1 and 160),
  body       text not null check (char_length(trim(body)) between 1 and 1000),
  data       jsonb not null default '{}'::jsonb,
  read_at    timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists notifications_user_created_idx
  on public.notifications (user_id, created_at desc);

create index if not exists notifications_unread_idx
  on public.notifications (user_id)
  where read_at is null;

alter table public.notifications enable row level security;

revoke all on public.notifications from anon, authenticated;
grant select, update on public.notifications to authenticated;

drop policy if exists "notifications_select_own" on public.notifications;
create policy "notifications_select_own"
  on public.notifications for select
  to authenticated
  using (user_id = auth.uid());

drop policy if exists "notifications_update_own" on public.notifications;
create policy "notifications_update_own"
  on public.notifications for update
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

create or replace function public.protect_notification_fields()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if coalesce(current_setting('forgevyn.internal', true), '') <> 'on'
     and coalesce(current_setting('request.jwt.claim.role', true), '')
         in ('anon', 'authenticated') then
    new.user_id    := old.user_id;
    new.actor_id   := old.actor_id;
    new.type       := old.type;
    new.title      := old.title;
    new.body       := old.body;
    new.data       := old.data;
    new.created_at := old.created_at;
  end if;

  return new;
end;
$$;

drop trigger if exists notifications_protect_fields on public.notifications;
create trigger notifications_protect_fields
  before update on public.notifications
  for each row execute function public.protect_notification_fields();

create or replace function public.insert_notification(
  p_user_id uuid,
  p_type text,
  p_title text,
  p_body text,
  p_data jsonb default '{}'::jsonb,
  p_actor_id uuid default null
)
returns uuid
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  if p_user_id is null or p_type is null or p_title is null or p_body is null then
    return null;
  end if;

  insert into public.notifications (user_id, actor_id, type, title, body, data)
  values (
    p_user_id,
    p_actor_id,
    left(trim(p_type), 60),
    left(trim(p_title), 160),
    left(trim(p_body), 1000),
    coalesce(p_data, '{}'::jsonb)
  )
  returning id into v_id;

  return v_id;
end;
$$;

revoke all on function public.insert_notification(uuid, text, text, text, jsonb, uuid) from public;
grant execute on function public.insert_notification(uuid, text, text, text, jsonb, uuid) to service_role;

create or replace function public.create_moderation_notification(
  p_user_id uuid,
  p_title text,
  p_body text,
  p_data jsonb default '{}'::jsonb
)
returns uuid
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.is_moderator() then
    raise exception 'Moderator access required.' using errcode = '42501';
  end if;

  return public.insert_notification(
    p_user_id,
    'moderation_warning',
    p_title,
    p_body,
    coalesce(p_data, '{}'::jsonb),
    auth.uid()
  );
end;
$$;

revoke all on function public.create_moderation_notification(uuid, text, text, jsonb) from public;
grant execute on function public.create_moderation_notification(uuid, text, text, jsonb) to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1
         from pg_publication_tables
        where pubname = 'supabase_realtime'
          and schemaname = 'public'
          and tablename = 'notifications'
     ) then
    execute 'alter publication supabase_realtime add table public.notifications';
  end if;
end;
$$;

create table if not exists public.game_comments (
  id         uuid primary key default gen_random_uuid(),
  game_id    uuid not null references public.games (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  body       text not null check (char_length(trim(body)) between 1 and 500),
  created_at timestamptz not null default now()
);

create index if not exists game_comments_game_idx
  on public.game_comments (game_id, created_at desc);

alter table public.game_comments enable row level security;

revoke all on public.game_comments from anon, authenticated;
grant select on public.game_comments to anon, authenticated;
grant insert, delete on public.game_comments to authenticated;

drop policy if exists "game_comments_public_read" on public.game_comments;
create policy "game_comments_public_read"
  on public.game_comments for select
  to anon, authenticated
  using (
    exists (
      select 1
        from public.games g
       where g.id = game_id
         and (g.status = 'published' or g.creator_id = auth.uid())
    )
  );

drop policy if exists "game_comments_insert_own" on public.game_comments;
create policy "game_comments_insert_own"
  on public.game_comments for insert
  to authenticated
  with check (
    auth.uid() = user_id
    and exists (
      select 1
        from public.games g
       where g.id = game_id
         and g.status = 'published'
         and not g.is_banned
    )
  );

drop policy if exists "game_comments_delete_own" on public.game_comments;
create policy "game_comments_delete_own"
  on public.game_comments for delete
  to authenticated
  using (auth.uid() = user_id);

create or replace function public.notify_game_like()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_creator uuid;
  v_title text;
  v_username text;
begin
  select g.creator_id, g.title
    into v_creator, v_title
    from public.games g
   where g.id = new.game_id;

  if v_creator is null or v_creator = new.user_id then
    return null;
  end if;

  select username into v_username
    from public.profiles
   where id = new.user_id;

  perform public.insert_notification(
    v_creator,
    'game_like',
    'New like',
    coalesce('@' || v_username, 'Someone') || ' liked your game "' || v_title || '"',
    jsonb_build_object(
      'gameId', new.game_id,
      'actorId', new.user_id
    ),
    new.user_id
  );

  return null;
end;
$$;

drop trigger if exists game_likes_notify on public.game_likes;
create trigger game_likes_notify
  after insert on public.game_likes
  for each row execute function public.notify_game_like();

create or replace function public.notify_game_comment()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_creator uuid;
  v_title text;
  v_username text;
begin
  select g.creator_id, g.title
    into v_creator, v_title
    from public.games g
   where g.id = new.game_id;

  if v_creator is null or v_creator = new.user_id then
    return null;
  end if;

  select username into v_username
    from public.profiles
   where id = new.user_id;

  perform public.insert_notification(
    v_creator,
    'game_comment',
    'New comment',
    coalesce('@' || v_username, 'Someone') || ' commented on "' || v_title || '"',
    jsonb_build_object(
      'gameId', new.game_id,
      'commentId', new.id,
      'actorId', new.user_id
    ),
    new.user_id
  );

  return null;
end;
$$;

drop trigger if exists game_comments_notify on public.game_comments;
create trigger game_comments_notify
  after insert on public.game_comments
  for each row execute function public.notify_game_comment();


-- ---------------------------------------------------------------------------


-- Done. Sanity check (optional, run on its own):
-- select tablename, policyname, cmd from pg_policies
--  where schemaname = 'public' order by tablename, policyname;
-- ---------------------------------------------------------------------------


-- ============================================================================
-- ForgeVyn personalized 9:16 Discovery Feed
-- Run ONCE in the Supabase SQL Editor (safe to run again).
--
-- Adds:
--   * games.template_slug — starter template a game was built from
--   * per-user replay tracking on game_play_sessions / game_play_stats
--   * feed_history — recent games a signed-in player has already seen
--   * feed_candidates() — one RPC returning published 9:16 games with all
--     engagement and report signals needed for ranking
--   * record_feed_view() — batched, private feed-history writes
-- ============================================================================


-- 1. GAME METADATA -----------------------------------------------------------
alter table public.games
  add column if not exists template_slug text;

create index if not exists games_template_slug_idx
  on public.games (template_slug)
  where template_slug is not null;


-- 2. REPLAY TRACKING --------------------------------------------------------
alter table public.game_play_sessions
  add column if not exists user_id uuid;

create index if not exists game_play_sessions_user_idx
  on public.game_play_sessions (user_id, last_active_seconds desc)
  where user_id is not null;

alter table public.game_play_stats
  add column if not exists replays bigint not null default 0;

grant select on public.game_play_sessions to authenticated;

alter table public.game_play_sessions enable row level security;

drop policy if exists "play_sessions_select_own" on public.game_play_sessions;
create policy "play_sessions_select_own"
  on public.game_play_sessions for select
  to authenticated
  using (auth.uid() = user_id);


-- 3. FEED HISTORY -----------------------------------------------------------
create table if not exists public.feed_history (
  user_id uuid not null references auth.users (id) on delete cascade,
  game_id uuid not null references public.games (id) on delete cascade,
  seen_at timestamptz not null default now(),
  primary key (user_id, game_id)
);

create index if not exists feed_history_recent_idx
  on public.feed_history (user_id, seen_at desc);

alter table public.feed_history enable row level security;

drop policy if exists "feed_history_select_own" on public.feed_history;
create policy "feed_history_select_own"
  on public.feed_history for select
  to authenticated
  using (auth.uid() = user_id);

grant select on public.feed_history to authenticated;


-- 4. RECORD A PLAY (user-aware, counts replays) -----------------------------
create or replace function public.record_game_play(
  p_game_id uuid,
  p_session_id text,
  p_active_seconds integer
)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_game public.games%rowtype;
  v_session_id text := nullif(trim(p_session_id), '');
  v_seconds integer := greatest(coalesce(p_active_seconds, 0), 0);
  v_user_id uuid := auth.uid();
  v_existing boolean := false;
  v_replay boolean := false;
  v_last integer := 0;
  v_delta integer;
begin
  if v_session_id is null or char_length(v_session_id) > 100 then
    raise exception 'Invalid play session.' using errcode = '22023';
  end if;

  select * into v_game
    from public.games
   where id = p_game_id
     and status = 'published'
     and not is_banned;

  if not found then
    raise exception 'Game is not available.' using errcode = '22023';
  end if;

  select true into v_existing
    from public.game_play_sessions
   where game_id = p_game_id
     and session_id = v_session_id;

  if coalesce(v_existing, false) then
    select last_active_seconds into v_last
      from public.game_play_sessions
     where game_id = p_game_id
       and session_id = v_session_id;
  else
    -- A signed-in player opening the same game in a fresh session is a replay.
    if v_user_id is not null then
      select true into v_replay
        from public.game_play_sessions
       where game_id = p_game_id
         and user_id = v_user_id;
    end if;

    insert into public.game_play_sessions
      (game_id, session_id, user_id, last_active_seconds)
    values
      (p_game_id, v_session_id, v_user_id, least(v_seconds, 86400));
  end if;

  v_delta := least(greatest(v_seconds - v_last, 0), 300);

  update public.game_play_sessions
     set last_active_seconds = v_last + v_delta,
         updated_at = now()
   where game_id = p_game_id
     and session_id = v_session_id;

  insert into public.game_play_stats
    (game_id, creator_id, plays, active_play_seconds, replays)
  values
    (p_game_id, v_game.creator_id,
     case when coalesce(v_existing, false) then 0 else 1 end,
     v_delta,
     case when coalesce(v_replay, false) then 1 else 0 end)
  on conflict (game_id) do update
     set plays = public.game_play_stats.plays + excluded.plays,
         active_play_seconds = public.game_play_stats.active_play_seconds + excluded.active_play_seconds,
         replays = public.game_play_stats.replays + excluded.replays,
         updated_at = now();
end;
$$;

revoke all on function public.record_game_play(uuid, text, integer) from public;
grant execute on function public.record_game_play(uuid, text, integer) to anon, authenticated;


-- 5. CANDIDATE RPC ----------------------------------------------------------
create or replace function public.feed_candidates()
returns table (
  id uuid,
  title text,
  description text,
  hashtags text[],
  thumbnail_url text,
  game_code text,
  ad_mode text,
  likes_count integer,
  saves_count integer,
  created_at timestamptz,
  template_slug text,
  creator_username text,
  plays bigint,
  active_play_seconds bigint,
  replays bigint,
  report_count bigint,
  spam_report_count bigint,
  clickbait_report_count bigint
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    g.id,
    g.title,
    g.description,
    g.hashtags,
    g.thumbnail_url,
    g.game_code,
    g.ad_mode,
    g.likes_count,
    g.saves_count,
    g.created_at,
    g.template_slug,
    p.username,
    coalesce(s.plays, 0),
    coalesce(s.active_play_seconds, 0),
    coalesce(s.replays, 0),
    coalesce(r.report_count, 0),
    coalesce(r.spam_report_count, 0),
    coalesce(r.clickbait_report_count, 0)
  from public.games g
  left join public.profiles p on p.id = g.creator_id
  left join public.game_play_stats s on s.game_id = g.id
  left join (
    select
      game_id,
      count(*) as report_count,
      count(*) filter (where reason = 'spam') as spam_report_count,
      count(*) filter (where reason = 'clickbait') as clickbait_report_count
    from public.game_reports
    group by game_id
  ) r on r.game_id = g.id
  where g.status = 'published'
    and g.is_published
    and not g.is_banned
    and g.aspect_ratio = '9:16'
$$;

revoke all on function public.feed_candidates() from public;
grant execute on function public.feed_candidates() to anon, authenticated;


-- 6. RECENT-FEED-HISTORY WRITES ---------------------------------------------
create or replace function public.record_feed_view(p_game_ids uuid[])
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then
    return;
  end if;

  insert into public.feed_history (user_id, game_id, seen_at)
  select v_user_id, game_id, now()
    from unnest(coalesce(p_game_ids, '{}'::uuid[])) as game_id
   where game_id is not null
     and exists (select 1 from public.games where id = game_id)
  on conflict (user_id, game_id) do update
     set seen_at = excluded.seen_at;
end;
$$;

revoke all on function public.record_feed_view(uuid[]) from public;
grant execute on function public.record_feed_view(uuid[]) to authenticated;



-- ============================================================================
-- ForgeVyn profiles, Click social graph and end-to-end encrypted direct chat
-- Run ONCE in the Supabase SQL Editor (safe to run again).
--
-- Adds:
--   * profiles.display_name / bio / avatar_url
--   * user_clicks (one-way "Click") + social_state/toggle_click RPCs
--   * conversations, conversation_participants, messages
--   * user_chat_keys — public ECDH key + passphrase-wrapped private key
--   * avatars Storage bucket (owner-only writes, public reads)
-- ============================================================================


-- 1. PROFILE FIELDS ---------------------------------------------------------
alter table public.profiles
  add column if not exists display_name text,
  add column if not exists bio text not null default '',
  add column if not exists avatar_url text;

update public.profiles
   set display_name = username
 where display_name is null or trim(display_name) = '';

create index if not exists profiles_username_lower_idx
  on public.profiles (lower(username));

-- Existing RLS already enforces public read and owner-only update. The
-- protect_profile_fields trigger keeps tier/balance/game_count locked.


-- 2. CLICKS -----------------------------------------------------------------
create table if not exists public.user_clicks (
  follower_id uuid not null references auth.users (id) on delete cascade,
  target_id   uuid not null references auth.users (id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (follower_id, target_id),
  constraint user_clicks_no_self check (follower_id <> target_id)
);

create index if not exists user_clicks_target_idx
  on public.user_clicks (target_id, created_at desc);

create index if not exists user_clicks_follower_idx
  on public.user_clicks (follower_id, created_at desc);

alter table public.user_clicks enable row level security;

drop policy if exists "user_clicks_public_read" on public.user_clicks;
create policy "user_clicks_public_read"
  on public.user_clicks for select
  to anon, authenticated
  using (true);

drop policy if exists "user_clicks_insert_own" on public.user_clicks;
create policy "user_clicks_insert_own"
  on public.user_clicks for insert
  to authenticated
  with check (auth.uid() = follower_id and follower_id <> target_id);

drop policy if exists "user_clicks_delete_own" on public.user_clicks;
create policy "user_clicks_delete_own"
  on public.user_clicks for delete
  to authenticated
  using (auth.uid() = follower_id);

grant select on public.user_clicks to anon, authenticated;
grant insert, delete on public.user_clicks to authenticated;

create or replace function public.social_state(p_target_id uuid)
returns table (
  clicked boolean,
  clicked_you boolean,
  click_count bigint,
  clicked_by_count bigint
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    exists (
      select 1 from public.user_clicks
       where follower_id = auth.uid() and target_id = p_target_id
    ),
    exists (
      select 1 from public.user_clicks
       where follower_id = p_target_id and target_id = auth.uid()
    ),
    (select count(*) from public.user_clicks where follower_id = p_target_id),
    (select count(*) from public.user_clicks where target_id = p_target_id)
$$;

revoke all on function public.social_state(uuid) from public;
grant execute on function public.social_state(uuid) to anon, authenticated;

create or replace function public.toggle_click(p_target_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_clicked boolean := false;
begin
  if v_user_id is null then
    raise exception 'Sign in to click a player.' using errcode = '42501';
  end if;

  if p_target_id is null or p_target_id = v_user_id then
    raise exception 'You cannot click yourself.' using errcode = '22023';
  end if;

  if not exists (select 1 from public.profiles where id = p_target_id) then
    raise exception 'That player does not exist.' using errcode = '22023';
  end if;

  if exists (
    select 1 from public.user_clicks
     where follower_id = v_user_id and target_id = p_target_id
  ) then
    delete from public.user_clicks
     where follower_id = v_user_id and target_id = p_target_id;
    v_clicked := false;
  else
    insert into public.user_clicks (follower_id, target_id)
    values (v_user_id, p_target_id);
    v_clicked := true;
  end if;

  return v_clicked;
end;
$$;

revoke all on function public.toggle_click(uuid) from public;
grant execute on function public.toggle_click(uuid) to authenticated;


-- 3. ENCRYPTED CHAT ---------------------------------------------------------
create table if not exists public.conversations (
  id uuid primary key default gen_random_uuid(),
  created_by uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.conversation_participants (
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (conversation_id, user_id)
);

create index if not exists conversation_participants_user_idx
  on public.conversation_participants (user_id);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  sender_id uuid not null references auth.users (id) on delete cascade,
  ciphertext text not null,
  iv text not null,
  created_at timestamptz not null default now()
);

create index if not exists messages_conversation_idx
  on public.messages (conversation_id, created_at desc);

create or replace function public.is_conversation_member(p_conversation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.conversation_participants
     where conversation_id = p_conversation_id
       and user_id = auth.uid()
  );
$$;

alter table public.conversations enable row level security;
alter table public.conversation_participants enable row level security;
alter table public.messages enable row level security;

drop policy if exists "conversations_member_read" on public.conversations;
create policy "conversations_member_read"
  on public.conversations for select
  to authenticated
  using (public.is_conversation_member(id));

drop policy if exists "participants_member_read" on public.conversation_participants;
create policy "participants_member_read"
  on public.conversation_participants for select
  to authenticated
  using (public.is_conversation_member(conversation_id));

drop policy if exists "messages_member_read" on public.messages;
create policy "messages_member_read"
  on public.messages for select
  to authenticated
  using (public.is_conversation_member(conversation_id));

drop policy if exists "messages_member_insert" on public.messages;
create policy "messages_member_insert"
  on public.messages for insert
  to authenticated
  with check (
    sender_id = auth.uid()
    and public.is_conversation_member(conversation_id)
  );

grant select on public.conversations to authenticated;
grant select on public.conversation_participants to authenticated;
grant select, insert on public.messages to authenticated;

-- Chat is only available to players who clicked each other.
create or replace function public.create_conversation_with(p_target_id uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_conversation_id uuid;
  v_mutual boolean := false;
begin
  if v_user_id is null then
    raise exception 'Sign in to message a player.' using errcode = '42501';
  end if;

  if p_target_id is null or p_target_id = v_user_id then
    raise exception 'Invalid chat target.' using errcode = '22023';
  end if;

  select exists (
    select 1
      from public.user_clicks a
      join public.user_clicks b
        on a.follower_id = v_user_id
       and a.target_id = p_target_id
       and b.follower_id = p_target_id
       and b.target_id = v_user_id
  ) into v_mutual;

  if not coalesce(v_mutual, false) then
    raise exception 'Click each other first to start a chat.' using errcode = '42501';
  end if;

  select cp.conversation_id
    into v_conversation_id
    from public.conversation_participants cp
   where cp.user_id in (v_user_id, p_target_id)
   group by cp.conversation_id
  having count(distinct cp.user_id) = 2
   limit 1;

  if v_conversation_id is null then
    insert into public.conversations (created_by)
    values (v_user_id)
    returning id into v_conversation_id;

    insert into public.conversation_participants (conversation_id, user_id)
    values (v_conversation_id, v_user_id), (v_conversation_id, p_target_id);
  end if;

  return v_conversation_id;
end;
$$;

revoke all on function public.create_conversation_with(uuid) from public;
grant execute on function public.create_conversation_with(uuid) to authenticated;


-- 4. ENCRYPTED KEY STORAGE --------------------------------------------------
-- public_key is readable by other players so they can derive a shared secret.
-- private_wrapped is the user's ECDH private key encrypted with a passphrase;
-- the server never sees the plaintext private key.
create table if not exists public.user_chat_keys (
  user_id uuid primary key references auth.users (id) on delete cascade,
  public_key text not null,
  private_wrapped text not null,
  wrap_salt text not null,
  wrap_iv text not null,
  created_at timestamptz not null default now()
);

alter table public.user_chat_keys enable row level security;

drop policy if exists "chat_keys_public_read" on public.user_chat_keys;
create policy "chat_keys_public_read"
  on public.user_chat_keys for select
  to anon, authenticated
  using (true);

drop policy if exists "chat_keys_insert_own" on public.user_chat_keys;
create policy "chat_keys_insert_own"
  on public.user_chat_keys for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "chat_keys_update_own" on public.user_chat_keys;
create policy "chat_keys_update_own"
  on public.user_chat_keys for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

grant select on public.user_chat_keys to anon, authenticated;
grant insert, update on public.user_chat_keys to authenticated;


-- 5. AVATAR STORAGE ---------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('avatars', 'avatars', true)
on conflict (id) do nothing;

drop policy if exists "avatars_public_read" on storage.objects;
create policy "avatars_public_read"
  on storage.objects for select
  to anon, authenticated
  using (bucket_id = 'avatars');

drop policy if exists "avatars_owner_insert" on storage.objects;
create policy "avatars_owner_insert"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "avatars_owner_update" on storage.objects;
create policy "avatars_owner_update"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "avatars_owner_delete" on storage.objects;
create policy "avatars_owner_delete"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  );


-- ============================================================================
-- ForgeVyn personalized 9:16 Discovery Feed
-- Run ONCE in the Supabase SQL Editor (safe to run again).
--
-- Adds:
--   * games.template_slug — starter template a game was built from
--   * per-user replay tracking on game_play_sessions / game_play_stats
--   * feed_history — recent games a signed-in player has already seen
--   * feed_candidates() — one RPC returning published 9:16 games with all
--     engagement and report signals needed for ranking
--   * record_feed_view() — batched, private feed-history writes
-- ============================================================================


-- 1. GAME METADATA -----------------------------------------------------------
alter table public.games
  add column if not exists template_slug text;

create index if not exists games_template_slug_idx
  on public.games (template_slug)
  where template_slug is not null;


-- 2. REPLAY TRACKING --------------------------------------------------------
alter table public.game_play_sessions
  add column if not exists user_id uuid;

create index if not exists game_play_sessions_user_idx
  on public.game_play_sessions (user_id, last_active_seconds desc)
  where user_id is not null;

alter table public.game_play_stats
  add column if not exists replays bigint not null default 0;

grant select on public.game_play_sessions to authenticated;

alter table public.game_play_sessions enable row level security;

drop policy if exists "play_sessions_select_own" on public.game_play_sessions;
create policy "play_sessions_select_own"
  on public.game_play_sessions for select
  to authenticated
  using (auth.uid() = user_id);


-- 3. FEED HISTORY -----------------------------------------------------------
create table if not exists public.feed_history (
  user_id uuid not null references auth.users (id) on delete cascade,
  game_id uuid not null references public.games (id) on delete cascade,
  seen_at timestamptz not null default now(),
  primary key (user_id, game_id)
);

create index if not exists feed_history_recent_idx
  on public.feed_history (user_id, seen_at desc);

alter table public.feed_history enable row level security;

drop policy if exists "feed_history_select_own" on public.feed_history;
create policy "feed_history_select_own"
  on public.feed_history for select
  to authenticated
  using (auth.uid() = user_id);

grant select on public.feed_history to authenticated;


-- 4. RECORD A PLAY (user-aware, counts replays) -----------------------------
create or replace function public.record_game_play(
  p_game_id uuid,
  p_session_id text,
  p_active_seconds integer
)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_game public.games%rowtype;
  v_session_id text := nullif(trim(p_session_id), '');
  v_seconds integer := greatest(coalesce(p_active_seconds, 0), 0);
  v_user_id uuid := auth.uid();
  v_existing boolean := false;
  v_replay boolean := false;
  v_last integer := 0;
  v_delta integer;
begin
  if v_session_id is null or char_length(v_session_id) > 100 then
    raise exception 'Invalid play session.' using errcode = '22023';
  end if;

  select * into v_game
    from public.games
   where id = p_game_id
     and status = 'published'
     and not is_banned;

  if not found then
    raise exception 'Game is not available.' using errcode = '22023';
  end if;

  select true into v_existing
    from public.game_play_sessions
   where game_id = p_game_id
     and session_id = v_session_id;

  if coalesce(v_existing, false) then
    select last_active_seconds into v_last
      from public.game_play_sessions
     where game_id = p_game_id
       and session_id = v_session_id;
  else
    -- A signed-in player opening the same game in a fresh session is a replay.
    if v_user_id is not null then
      select true into v_replay
        from public.game_play_sessions
       where game_id = p_game_id
         and user_id = v_user_id;
    end if;

    insert into public.game_play_sessions
      (game_id, session_id, user_id, last_active_seconds)
    values
      (p_game_id, v_session_id, v_user_id, least(v_seconds, 86400));
  end if;

  v_delta := least(greatest(v_seconds - v_last, 0), 300);

  update public.game_play_sessions
     set last_active_seconds = v_last + v_delta,
         updated_at = now()
   where game_id = p_game_id
     and session_id = v_session_id;

  insert into public.game_play_stats
    (game_id, creator_id, plays, active_play_seconds, replays)
  values
    (p_game_id, v_game.creator_id,
     case when coalesce(v_existing, false) then 0 else 1 end,
     v_delta,
     case when coalesce(v_replay, false) then 1 else 0 end)
  on conflict (game_id) do update
     set plays = public.game_play_stats.plays + excluded.plays,
         active_play_seconds = public.game_play_stats.active_play_seconds + excluded.active_play_seconds,
         replays = public.game_play_stats.replays + excluded.replays,
         updated_at = now();
end;
$$;

revoke all on function public.record_game_play(uuid, text, integer) from public;
grant execute on function public.record_game_play(uuid, text, integer) to anon, authenticated;


-- 5. CANDIDATE RPC ----------------------------------------------------------
drop function if exists public.feed_candidates();

create or replace function public.feed_candidates()
returns table (
  id uuid,
  title text,
  description text,
  hashtags text[],
  thumbnail_url text,
  game_code text,
  ad_mode text,
  likes_count integer,
  saves_count integer,
  created_at timestamptz,
  template_slug text,
  creator_id uuid,
  creator_username text,
  plays bigint,
  active_play_seconds bigint,
  replays bigint,
  report_count bigint,
  spam_report_count bigint,
  clickbait_report_count bigint
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    g.id,
    g.title,
    g.description,
    g.hashtags,
    g.thumbnail_url,
    g.game_code,
    g.ad_mode,
    g.likes_count,
    g.saves_count,
    g.created_at,
    g.template_slug,
    g.creator_id,
    p.username,
    coalesce(s.plays, 0),
    coalesce(s.active_play_seconds, 0),
    coalesce(s.replays, 0),
    coalesce(r.report_count, 0),
    coalesce(r.spam_report_count, 0),
    coalesce(r.clickbait_report_count, 0)
  from public.games g
  left join public.profiles p on p.id = g.creator_id
  left join public.game_play_stats s on s.game_id = g.id
  left join (
    select
      game_id,
      count(*) as report_count,
      count(*) filter (where reason = 'spam') as spam_report_count,
      count(*) filter (where reason = 'clickbait') as clickbait_report_count
    from public.game_reports
    group by game_id
  ) r on r.game_id = g.id
  where g.status = 'published'
    and g.is_published
    and not g.is_banned
    and g.aspect_ratio = '9:16'
$$;

revoke all on function public.feed_candidates() from public;
grant execute on function public.feed_candidates() to anon, authenticated;


-- 6. RECENT-FEED-HISTORY WRITES ---------------------------------------------
create or replace function public.record_feed_view(p_game_ids uuid[])
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then
    return;
  end if;

  insert into public.feed_history (user_id, game_id, seen_at)
  select v_user_id, game_id, now()
    from unnest(coalesce(p_game_ids, '{}'::uuid[])) as game_id
   where game_id is not null
     and exists (select 1 from public.games where id = game_id)
  on conflict (user_id, game_id) do update
     set seen_at = excluded.seen_at;
end;
$$;

revoke all on function public.record_feed_view(uuid[]) from public;
grant execute on function public.record_feed_view(uuid[]) to authenticated;



-- ============================================================================
-- Seamless chat keys: remove passphrase gating.
-- Run ONCE in the Supabase SQL Editor (safe to run again).
--
-- Private keys move to an owner-only column; public keys move to a separate
-- publicly readable table so participants can still derive a shared secret.
-- ============================================================================

alter table public.user_chat_keys
  add column if not exists private_key_raw text;

-- Legacy passphrase-wrapped columns are no longer required; the public key now
-- lives in user_public_keys.
alter table public.user_chat_keys alter column public_key drop not null;
alter table public.user_chat_keys alter column private_wrapped drop not null;
alter table public.user_chat_keys alter column wrap_salt drop not null;
alter table public.user_chat_keys alter column wrap_iv drop not null;

-- Public keys are readable by authenticated players for ECDH key exchange.
create table if not exists public.user_public_keys (
  user_id uuid primary key references auth.users (id) on delete cascade,
  public_key text not null,
  created_at timestamptz not null default now()
);

alter table public.user_public_keys enable row level security;

drop policy if exists "chat_keys_public_read" on public.user_chat_keys;
drop policy if exists "chat_keys_owner_read" on public.user_chat_keys;
create policy "chat_keys_owner_read"
  on public.user_chat_keys for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "public_keys_public_read" on public.user_public_keys;
create policy "public_keys_public_read"
  on public.user_public_keys for select
  to anon, authenticated
  using (true);

drop policy if exists "public_keys_insert_own" on public.user_public_keys;
create policy "public_keys_insert_own"
  on public.user_public_keys for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "public_keys_update_own" on public.user_public_keys;
create policy "public_keys_update_own"
  on public.user_public_keys for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

revoke select on public.user_chat_keys from anon;
grant select on public.user_chat_keys to authenticated;
grant insert, update on public.user_chat_keys to authenticated;
grant select on public.user_public_keys to anon, authenticated;
grant insert, update on public.user_public_keys to authenticated;

-- Keep existing public keys so conversations continue to work.
insert into public.user_public_keys (user_id, public_key)
select user_id, public_key
  from public.user_chat_keys
 where public_key is not null
on conflict (user_id) do nothing;



-- ============================================================================
-- ForgeVyn account privacy and user blocking
-- Run ONCE in the Supabase SQL Editor (safe to run again).
--
-- Adds:
--   * profiles.is_private  (Public vs Private account)
--   * user_blocks         (blocker_id / blocked_id)
--   * block_user / unblock_user RPCs (also remove existing clicks)
--   * privacy + block enforcement in toggle_click, social_state and chat
-- ============================================================================


-- 1. PRIVACY ---------------------------------------------------------------
alter table public.profiles
  add column if not exists is_private boolean not null default false;


-- 2. BLOCKS ----------------------------------------------------------------
create table if not exists public.user_blocks (
  blocker_id uuid not null references auth.users (id) on delete cascade,
  blocked_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  constraint user_blocks_no_self check (blocker_id <> blocked_id)
);

create index if not exists user_blocks_blocked_idx
  on public.user_blocks (blocked_id);

alter table public.user_blocks enable row level security;

drop policy if exists "user_blocks_read_own" on public.user_blocks;
create policy "user_blocks_read_own"
  on public.user_blocks for select
  to authenticated
  using (auth.uid() = blocker_id);

drop policy if exists "user_blocks_insert_own" on public.user_blocks;
create policy "user_blocks_insert_own"
  on public.user_blocks for insert
  to authenticated
  with check (auth.uid() = blocker_id and blocker_id <> blocked_id);

drop policy if exists "user_blocks_delete_own" on public.user_blocks;
create policy "user_blocks_delete_own"
  on public.user_blocks for delete
  to authenticated
  using (auth.uid() = blocker_id);

grant select, insert, delete on public.user_blocks to authenticated;

-- Security-definer helper so policies can check blocks without exposing rows.
create or replace function public.is_blocked_between(p_a uuid, p_b uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.user_blocks
     where (blocker_id = p_a and blocked_id = p_b)
        or (blocker_id = p_b and blocked_id = p_a)
  )
$$;

revoke all on function public.is_blocked_between(uuid, uuid) from public;
grant execute on function public.is_blocked_between(uuid, uuid) to authenticated;

create or replace function public.block_user(p_target_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then
    raise exception 'Sign in to block a player.' using errcode = '42501';
  end if;

  if p_target_id is null or p_target_id = v_user_id then
    raise exception 'You cannot block yourself.' using errcode = '22023';
  end if;

  insert into public.user_blocks (blocker_id, blocked_id)
  values (v_user_id, p_target_id)
  on conflict do nothing;

  -- Blocking ends any existing connection in both directions.
  delete from public.user_clicks
   where (follower_id = v_user_id and target_id = p_target_id)
      or (follower_id = p_target_id and target_id = v_user_id);
end;
$$;

revoke all on function public.block_user(uuid) from public;
grant execute on function public.block_user(uuid) to authenticated;

create or replace function public.unblock_user(p_target_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then
    raise exception 'Sign in to unblock a player.' using errcode = '42501';
  end if;

  delete from public.user_blocks
   where blocker_id = v_user_id
     and blocked_id = p_target_id;
end;
$$;

revoke all on function public.unblock_user(uuid) from public;
grant execute on function public.unblock_user(uuid) to authenticated;


-- 3. CLICK ENFORCEMENT -----------------------------------------------------
create or replace function public.toggle_click(p_target_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_clicked boolean := false;
  v_private boolean := false;
begin
  if v_user_id is null then
    raise exception 'Sign in to click a player.' using errcode = '42501';
  end if;

  if p_target_id is null or p_target_id = v_user_id then
    raise exception 'You cannot click yourself.' using errcode = '22023';
  end if;

  if not exists (select 1 from public.profiles where id = p_target_id) then
    raise exception 'That player does not exist.' using errcode = '22023';
  end if;

  if public.is_blocked_between(v_user_id, p_target_id) then
    raise exception 'You cannot click this player.' using errcode = '42501';
  end if;

  select is_private into v_private
    from public.profiles
   where id = p_target_id;

  -- A private account only accepts clicks from people they clicked first.
  if coalesce(v_private, false)
     and not exists (
       select 1 from public.user_clicks
        where follower_id = p_target_id and target_id = v_user_id
     ) then
    raise exception 'This account is private.' using errcode = '42501';
  end if;

  if exists (
    select 1 from public.user_clicks
     where follower_id = v_user_id and target_id = p_target_id
  ) then
    delete from public.user_clicks
     where follower_id = v_user_id and target_id = p_target_id;
    v_clicked := false;
  else
    insert into public.user_clicks (follower_id, target_id)
    values (v_user_id, p_target_id);
    v_clicked := true;
  end if;

  return v_clicked;
end;
$$;

revoke all on function public.toggle_click(uuid) from public;
grant execute on function public.toggle_click(uuid) to authenticated;

-- Add block flags for the profile UI (return type changes, so recreate).
drop function if exists public.social_state(uuid);

create or replace function public.social_state(p_target_id uuid)
returns table (
  clicked boolean,
  clicked_you boolean,
  click_count bigint,
  clicked_by_count bigint,
  blocked_by_me boolean,
  blocked_me boolean
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    exists (
      select 1 from public.user_clicks
       where follower_id = auth.uid() and target_id = p_target_id
    ),
    exists (
      select 1 from public.user_clicks
       where follower_id = p_target_id and target_id = auth.uid()
    ),
    (select count(*) from public.user_clicks where follower_id = p_target_id),
    (select count(*) from public.user_clicks where target_id = p_target_id),
    exists (
      select 1 from public.user_blocks
       where blocker_id = auth.uid() and blocked_id = p_target_id
    ),
    exists (
      select 1 from public.user_blocks
       where blocker_id = p_target_id and blocked_id = auth.uid()
    )
$$;

revoke all on function public.social_state(uuid) from public;
grant execute on function public.social_state(uuid) to anon, authenticated;


-- 4. CHAT ENFORCEMENT ------------------------------------------------------
create or replace function public.create_conversation_with(p_target_id uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_conversation_id uuid;
  v_mutual boolean := false;
begin
  if v_user_id is null then
    raise exception 'Sign in to message a player.' using errcode = '42501';
  end if;

  if p_target_id is null or p_target_id = v_user_id then
    raise exception 'Invalid chat target.' using errcode = '22023';
  end if;

  if public.is_blocked_between(v_user_id, p_target_id) then
    raise exception 'You cannot message this player.' using errcode = '42501';
  end if;

  select exists (
    select 1
      from public.user_clicks a
      join public.user_clicks b
        on a.follower_id = v_user_id
       and a.target_id = p_target_id
       and b.follower_id = p_target_id
       and b.target_id = v_user_id
  ) into v_mutual;

  if not coalesce(v_mutual, false) then
    raise exception 'Click each other first to start a chat.' using errcode = '42501';
  end if;

  select cp.conversation_id
    into v_conversation_id
    from public.conversation_participants cp
   where cp.user_id in (v_user_id, p_target_id)
   group by cp.conversation_id
  having count(distinct cp.user_id) = 2
   limit 1;

  if v_conversation_id is null then
    insert into public.conversations (created_by)
    values (v_user_id)
    returning id into v_conversation_id;

    insert into public.conversation_participants (conversation_id, user_id)
    values (v_conversation_id, v_user_id), (v_conversation_id, p_target_id);
  end if;

  return v_conversation_id;
end;
$$;

revoke all on function public.create_conversation_with(uuid) from public;
grant execute on function public.create_conversation_with(uuid) to authenticated;

-- A blocked participant cannot send into a conversation.
drop policy if exists "messages_member_insert" on public.messages;
create policy "messages_member_insert"
  on public.messages for insert
  to authenticated
  with check (
    sender_id = auth.uid()
    and public.is_conversation_member(conversation_id)
    and not exists (
      select 1
        from public.conversation_participants cp
       where cp.conversation_id = messages.conversation_id
         and cp.user_id <> auth.uid()
         and public.is_blocked_between(auth.uid(), cp.user_id)
    )
  );



-- ============================================================================
-- Auto-create a direct chat when two players have clicked each other.
-- Run ONCE in the Supabase SQL Editor (safe to run again).
--
-- Adds:
--   * ensure_conversation(a, b) internal helper (not callable by clients)
--   * toggle_click now creates the chat on a mutual click
--   * create_conversation_with reuses the helper
--   * backfills chats for existing mutual clicks
-- ============================================================================

create or replace function public.ensure_conversation(p_a uuid, p_b uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_conversation_id uuid;
begin
  if p_a is null or p_b is null or p_a = p_b then
    return null;
  end if;

  select cp.conversation_id
    into v_conversation_id
    from public.conversation_participants cp
   where cp.user_id in (p_a, p_b)
   group by cp.conversation_id
  having count(distinct cp.user_id) = 2
   limit 1;

  if v_conversation_id is null then
    insert into public.conversations (created_by)
    values (p_a)
    returning id into v_conversation_id;

    insert into public.conversation_participants (conversation_id, user_id)
    values (v_conversation_id, p_a), (v_conversation_id, p_b);
  end if;

  return v_conversation_id;
end;
$$;

-- Internal only: clients must go through toggle_click/create_conversation_with.
revoke all on function public.ensure_conversation(uuid, uuid) from public;


create or replace function public.toggle_click(p_target_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_clicked boolean := false;
  v_private boolean := false;
begin
  if v_user_id is null then
    raise exception 'Sign in to click a player.' using errcode = '42501';
  end if;

  if p_target_id is null or p_target_id = v_user_id then
    raise exception 'You cannot click yourself.' using errcode = '22023';
  end if;

  if not exists (select 1 from public.profiles where id = p_target_id) then
    raise exception 'That player does not exist.' using errcode = '22023';
  end if;

  if public.is_blocked_between(v_user_id, p_target_id) then
    raise exception 'You cannot click this player.' using errcode = '42501';
  end if;

  select is_private into v_private
    from public.profiles
   where id = p_target_id;

  if coalesce(v_private, false)
     and not exists (
       select 1 from public.user_clicks
        where follower_id = p_target_id and target_id = v_user_id
     ) then
    raise exception 'This account is private.' using errcode = '42501';
  end if;

  if exists (
    select 1 from public.user_clicks
     where follower_id = v_user_id and target_id = p_target_id
  ) then
    delete from public.user_clicks
     where follower_id = v_user_id and target_id = p_target_id;
    v_clicked := false;
  else
    insert into public.user_clicks (follower_id, target_id)
    values (v_user_id, p_target_id);
    v_clicked := true;

    -- Mutual click: open the DM so it appears in both inboxes.
    if exists (
      select 1 from public.user_clicks
       where follower_id = p_target_id and target_id = v_user_id
    ) then
      perform public.ensure_conversation(v_user_id, p_target_id);
    end if;
  end if;

  return v_clicked;
end;
$$;

revoke all on function public.toggle_click(uuid) from public;
grant execute on function public.toggle_click(uuid) to authenticated;


create or replace function public.create_conversation_with(p_target_id uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_mutual boolean := false;
begin
  if v_user_id is null then
    raise exception 'Sign in to message a player.' using errcode = '42501';
  end if;

  if p_target_id is null or p_target_id = v_user_id then
    raise exception 'Invalid chat target.' using errcode = '22023';
  end if;

  if public.is_blocked_between(v_user_id, p_target_id) then
    raise exception 'You cannot message this player.' using errcode = '42501';
  end if;

  select exists (
    select 1
      from public.user_clicks a
      join public.user_clicks b
        on a.follower_id = v_user_id
       and a.target_id = p_target_id
       and b.follower_id = p_target_id
       and b.target_id = v_user_id
  ) into v_mutual;

  if not coalesce(v_mutual, false) then
    raise exception 'Click each other first to start a chat.' using errcode = '42501';
  end if;

  return public.ensure_conversation(v_user_id, p_target_id);
end;
$$;

revoke all on function public.create_conversation_with(uuid) from public;
grant execute on function public.create_conversation_with(uuid) to authenticated;


-- Backfill one DM per existing mutual click pair.
do $$
declare
  pair record;
begin
  for pair in
    select a.follower_id as user_a, a.target_id as user_b
      from public.user_clicks a
      join public.user_clicks b
        on b.follower_id = a.target_id
       and b.target_id = a.follower_id
     where a.follower_id < a.target_id
  loop
    perform public.ensure_conversation(pair.user_a, pair.user_b);
  end loop;
end;
$$;



-- ============================================================================
-- ForgeVyn social/chat polish support
-- Run ONCE in the Supabase SQL Editor (safe to run again).
--
-- Adds:
--   * profiles.clicks_given / clicks_received counters (trigger-maintained)
--   * conversation_participants.last_read_at + mark_conversation_read()
--   * unread_message_count() for the sidebar badge
--   * conversation_summaries() for a clean inbox
-- ============================================================================


-- 1. CLICK COUNTERS ---------------------------------------------------------
alter table public.profiles
  add column if not exists clicks_given integer not null default 0,
  add column if not exists clicks_received integer not null default 0;

update public.profiles p
   set clicks_given = c.given,
       clicks_received = c.received
  from (
    select
      id,
      (select count(*) from public.user_clicks where follower_id = p2.id) as given,
      (select count(*) from public.user_clicks where target_id = p2.id) as received
    from public.profiles p2
  ) c
 where c.id = p.id;

create or replace function public.sync_click_counters()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform set_config('forgevyn.internal', 'on', true);

  if tg_op = 'INSERT' then
    update public.profiles
       set clicks_given = clicks_given + 1
     where id = new.follower_id;

    update public.profiles
       set clicks_received = clicks_received + 1
     where id = new.target_id;

    return new;
  end if;

  if tg_op = 'DELETE' then
    update public.profiles
       set clicks_given = greatest(clicks_given - 1, 0)
     where id = old.follower_id;

    update public.profiles
       set clicks_received = greatest(clicks_received - 1, 0)
     where id = old.target_id;

    return old;
  end if;

  return null;
end;
$$;

drop trigger if exists user_clicks_sync_counters on public.user_clicks;
create trigger user_clicks_sync_counters
  after insert or delete on public.user_clicks
  for each row execute function public.sync_click_counters();

-- Clients may never write the counters directly.
create or replace function public.protect_profile_fields()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if coalesce(current_setting('forgevyn.internal', true), '') = 'on'
     or coalesce(current_setting('request.jwt.claim.role', true), '')
        not in ('anon', 'authenticated') then
    return new;
  end if;

  new.tier            := old.tier;
  new.balance         := old.balance;
  new.game_count      := old.game_count;
  new.clicks_given    := old.clicks_given;
  new.clicks_received := old.clicks_received;
  return new;
end;
$$;

drop trigger if exists profiles_protect_fields on public.profiles;
create trigger profiles_protect_fields
  before update on public.profiles
  for each row execute function public.protect_profile_fields();


-- 2. READ STATE ------------------------------------------------------------
alter table public.conversation_participants
  add column if not exists last_read_at timestamptz;

create or replace function public.mark_conversation_read(p_conversation_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
begin
  update public.conversation_participants
     set last_read_at = now()
   where conversation_id = p_conversation_id
     and user_id = auth.uid();
end;
$$;

revoke all on function public.mark_conversation_read(uuid) from public;
grant execute on function public.mark_conversation_read(uuid) to authenticated;

create or replace function public.unread_message_count()
returns bigint
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select count(*)
    from public.messages m
    join public.conversation_participants cp
      on cp.conversation_id = m.conversation_id
     and cp.user_id = auth.uid()
   where m.sender_id <> auth.uid()
     and m.created_at > coalesce(cp.last_read_at, 'epoch'::timestamptz)
$$;

revoke all on function public.unread_message_count() from public;
grant execute on function public.unread_message_count() to authenticated;


-- 3. INBOX SUMMARY ---------------------------------------------------------
create or replace function public.conversation_summaries()
returns table (
  conversation_id uuid,
  peer_id uuid,
  peer_username text,
  peer_display_name text,
  peer_avatar_url text,
  last_message_at timestamptz,
  unread_count bigint,
  created_at timestamptz
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    c.id,
    peer.id,
    peer.username,
    peer.display_name,
    peer.avatar_url,
    last_message.created_at,
    (
      select count(*)
        from public.messages m
       where m.conversation_id = c.id
         and m.sender_id <> auth.uid()
         and m.created_at > coalesce(mine.last_read_at, 'epoch'::timestamptz)
    ),
    c.created_at
  from public.conversation_participants mine
  join public.conversations c on c.id = mine.conversation_id
  join lateral (
    select p.id, p.username, p.display_name, p.avatar_url
      from public.conversation_participants other
      join public.profiles p on p.id = other.user_id
     where other.conversation_id = c.id
       and other.user_id <> mine.user_id
     limit 1
  ) peer on true
  left join lateral (
    select m.created_at
      from public.messages m
     where m.conversation_id = c.id
     order by m.created_at desc
     limit 1
  ) last_message on true
  where mine.user_id = auth.uid()
  order by coalesce(last_message.created_at, c.created_at) desc
$$;

revoke all on function public.conversation_summaries() from public;
grant execute on function public.conversation_summaries() to authenticated;



-- ============================================================================
-- ForgeVyn message requests + realtime chat
-- Run ONCE in the Supabase SQL Editor (safe to run again).
--
-- Adds:
--   * profiles.message_requests_enabled
--   * conversations.status / requested_by / requested_at
--   * request-aware send permissions (can_message_in_conversation)
--   * respond_message_request() accept / decline
--   * messages + conversations in the supabase_realtime publication
-- ============================================================================


-- 1. SETTINGS --------------------------------------------------------------
alter table public.profiles
  add column if not exists message_requests_enabled boolean not null default false;


-- 2. CONVERSATION REQUEST STATE -------------------------------------------
alter table public.conversations
  add column if not exists status text not null default 'accepted',
  add column if not exists requested_by uuid references auth.users (id) on delete set null,
  add column if not exists requested_at timestamptz;

alter table public.conversations
  drop constraint if exists conversations_status_check;

alter table public.conversations
  add constraint conversations_status_check
  check (status in ('pending', 'accepted'));

create index if not exists conversations_status_idx
  on public.conversations (status, requested_at desc)
  where status = 'pending';


-- 3. SEND PERMISSION -------------------------------------------------------
create or replace function public.can_message_in_conversation(
  p_conversation_id uuid,
  p_user_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from public.conversations c
      join public.conversation_participants cp
        on cp.conversation_id = c.id
       and cp.user_id = p_user_id
     where c.id = p_conversation_id
       and (
         c.status = 'accepted'
         or (c.status = 'pending' and c.requested_by = p_user_id)
       )
       and not exists (
         select 1
           from public.conversation_participants other
          where other.conversation_id = c.id
            and other.user_id <> p_user_id
            and public.is_blocked_between(p_user_id, other.user_id)
       )
  )
$$;

revoke all on function public.can_message_in_conversation(uuid, uuid) from public;
grant execute on function public.can_message_in_conversation(uuid, uuid) to authenticated;

drop policy if exists "messages_member_insert" on public.messages;
create policy "messages_member_insert"
  on public.messages for insert
  to authenticated
  with check (
    sender_id = auth.uid()
    and public.can_message_in_conversation(conversation_id, auth.uid())
  );


-- 4. CONVERSATION HELPERS -------------------------------------------------
create or replace function public.ensure_conversation_ex(
  p_a uuid,
  p_b uuid,
  p_pending boolean default false,
  p_requested_by uuid default null
)
returns uuid
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_conversation_id uuid;
begin
  if p_a is null or p_b is null or p_a = p_b then
    return null;
  end if;

  select cp.conversation_id
    into v_conversation_id
    from public.conversation_participants cp
   where cp.user_id in (p_a, p_b)
   group by cp.conversation_id
  having count(distinct cp.user_id) = 2
   limit 1;

  if v_conversation_id is null then
    insert into public.conversations
      (created_by, status, requested_by, requested_at)
    values (
      p_a,
      case when p_pending then 'pending' else 'accepted' end,
      case when p_pending then p_requested_by else null end,
      case when p_pending then now() else null end
    )
    returning id into v_conversation_id;

    insert into public.conversation_participants (conversation_id, user_id)
    values (v_conversation_id, p_a), (v_conversation_id, p_b);
  elsif not p_pending then
    -- A mutual connection or an accepted request upgrades a pending chat.
    update public.conversations
       set status = 'accepted', requested_by = null, requested_at = null
     where id = v_conversation_id
       and status = 'pending';
  end if;

  return v_conversation_id;
end;
$$;

revoke all on function public.ensure_conversation_ex(uuid, uuid, boolean, uuid) from public;

create or replace function public.ensure_conversation(p_a uuid, p_b uuid)
returns uuid
language sql
volatile
security definer
set search_path = public, pg_temp
as $$
  select public.ensure_conversation_ex(p_a, p_b, false, null)
$$;

revoke all on function public.ensure_conversation(uuid, uuid) from public;


-- 5. OPEN A CHAT (direct or request) --------------------------------------
create or replace function public.create_conversation_with(p_target_id uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_mutual boolean := false;
  v_private boolean := false;
  v_requests boolean := false;
  v_requires_request boolean;
begin
  if v_user_id is null then
    raise exception 'Sign in to message a player.' using errcode = '42501';
  end if;

  if p_target_id is null or p_target_id = v_user_id then
    raise exception 'Invalid chat target.' using errcode = '22023';
  end if;

  if public.is_blocked_between(v_user_id, p_target_id) then
    raise exception 'You cannot message this player.' using errcode = '42501';
  end if;

  select is_private, message_requests_enabled
    into v_private, v_requests
    from public.profiles
   where id = p_target_id;

  select exists (
    select 1
      from public.user_clicks a
      join public.user_clicks b
        on a.follower_id = v_user_id
       and a.target_id = p_target_id
       and b.follower_id = p_target_id
       and b.target_id = v_user_id
  ) into v_mutual;

  v_requires_request :=
    not coalesce(v_mutual, false)
    and (coalesce(v_private, false) or coalesce(v_requests, false));

  return public.ensure_conversation_ex(
    v_user_id,
    p_target_id,
    v_requires_request,
    case when v_requires_request then v_user_id else null end
  );
end;
$$;

revoke all on function public.create_conversation_with(uuid) from public;
grant execute on function public.create_conversation_with(uuid) to authenticated;


-- 6. ACCEPT / DECLINE A REQUEST -------------------------------------------
create or replace function public.respond_message_request(
  p_conversation_id uuid,
  p_accept boolean
)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_requested_by uuid;
begin
  if v_user_id is null then
    raise exception 'Sign in to manage message requests.' using errcode = '42501';
  end if;

  select requested_by into v_requested_by
    from public.conversations
   where id = p_conversation_id
     and status = 'pending';

  if v_requested_by is null or v_requested_by = v_user_id then
    raise exception 'No message request to answer.' using errcode = '22023';
  end if;

  if not exists (
    select 1 from public.conversation_participants
     where conversation_id = p_conversation_id and user_id = v_user_id
  ) then
    raise exception 'Not your message request.' using errcode = '42501';
  end if;

  if p_accept then
    update public.conversations
       set status = 'accepted', requested_by = null, requested_at = null
     where id = p_conversation_id;
  else
    delete from public.conversations where id = p_conversation_id;
  end if;
end;
$$;

revoke all on function public.respond_message_request(uuid, boolean) from public;
grant execute on function public.respond_message_request(uuid, boolean) to authenticated;


-- 7. INBOX SUMMARY (adds request state) -----------------------------------
drop function if exists public.conversation_summaries();

create or replace function public.conversation_summaries()
returns table (
  conversation_id uuid,
  peer_id uuid,
  peer_username text,
  peer_display_name text,
  peer_avatar_url text,
  last_message_at timestamptz,
  unread_count bigint,
  created_at timestamptz,
  status text,
  requested_by uuid
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    c.id,
    peer.id,
    peer.username,
    peer.display_name,
    peer.avatar_url,
    last_message.created_at,
    (
      select count(*)
        from public.messages m
       where m.conversation_id = c.id
         and m.sender_id <> auth.uid()
         and m.created_at > coalesce(mine.last_read_at, 'epoch'::timestamptz)
    ),
    c.created_at,
    c.status,
    c.requested_by
  from public.conversation_participants mine
  join public.conversations c on c.id = mine.conversation_id
  join lateral (
    select p.id, p.username, p.display_name, p.avatar_url
      from public.conversation_participants other
      join public.profiles p on p.id = other.user_id
     where other.conversation_id = c.id
       and other.user_id <> mine.user_id
     limit 1
  ) peer on true
  left join lateral (
    select m.created_at
      from public.messages m
     where m.conversation_id = c.id
     order by m.created_at desc
     limit 1
  ) last_message on true
  where mine.user_id = auth.uid()
  order by coalesce(last_message.created_at, c.created_at) desc
$$;

revoke all on function public.conversation_summaries() from public;
grant execute on function public.conversation_summaries() to authenticated;


-- 8. REALTIME ---------------------------------------------------------------
alter table public.messages replica identity full;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
       where pubname = 'supabase_realtime'
         and schemaname = 'public' and tablename = 'messages'
    ) then
      execute 'alter publication supabase_realtime add table public.messages';
    end if;

    if not exists (
      select 1 from pg_publication_tables
       where pubname = 'supabase_realtime'
         and schemaname = 'public' and tablename = 'conversations'
    ) then
      execute 'alter publication supabase_realtime add table public.conversations';
    end if;
  end if;
end;
$$;



-- ============================================================================
-- Chat polish: delete your own messages + one-message request limit
-- Run ONCE in the Supabase SQL Editor (safe to run again).
-- ============================================================================

-- Senders can delete their own messages.
drop policy if exists "messages_sender_delete" on public.messages;
create policy "messages_sender_delete"
  on public.messages for delete
  to authenticated
  using (sender_id = auth.uid());

grant delete on public.messages to authenticated;

-- A pending request allows exactly one message from the requester.
create or replace function public.can_message_in_conversation(
  p_conversation_id uuid,
  p_user_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from public.conversations c
      join public.conversation_participants cp
        on cp.conversation_id = c.id
       and cp.user_id = p_user_id
     where c.id = p_conversation_id
       and (
         c.status = 'accepted'
         or (
           c.status = 'pending'
           and c.requested_by = p_user_id
           and (
             select count(*)
               from public.messages m
              where m.conversation_id = c.id
                and m.sender_id = p_user_id
           ) < 1
         )
       )
       and not exists (
         select 1
           from public.conversation_participants other
          where other.conversation_id = c.id
            and other.user_id <> p_user_id
            and public.is_blocked_between(p_user_id, other.user_id)
       )
  )
$$;

revoke all on function public.can_message_in_conversation(uuid, uuid) from public;
grant execute on function public.can_message_in_conversation(uuid, uuid) to authenticated;



-- ============================================================================
-- One like notification per player + game
-- Run ONCE in the Supabase SQL Editor (safe to run again).
-- ============================================================================

create or replace function public.notify_game_like()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_creator uuid;
  v_title text;
  v_username text;
begin
  select g.creator_id, g.title
    into v_creator, v_title
    from public.games g
   where g.id = new.game_id;

  if v_creator is null or v_creator = new.user_id then
    return null;
  end if;

  -- A player gets exactly one like notification per game, even if they
  -- unlike and like again many times. Current likes_count still reflects
  -- the real like state for ranking.
  if exists (
    select 1
      from public.notifications n
     where n.user_id = v_creator
       and n.type = 'game_like'
       and n.actor_id = new.user_id
       and n.data ->> 'gameId' = new.game_id::text
  ) then
    return null;
  end if;

  select username into v_username
    from public.profiles
   where id = new.user_id;

  perform public.insert_notification(
    v_creator,
    'game_like',
    'New like',
    coalesce('@' || v_username, 'Someone') || ' liked your game "' || v_title || '"',
    jsonb_build_object(
      'gameId', new.game_id,
      'actorId', new.user_id
    ),
    new.user_id
  );

  return null;
end;
$$;

-- Clean up existing duplicate like notifications (keep the earliest).
delete from public.notifications n
using public.notifications keep
 where n.type = 'game_like'
   and keep.type = 'game_like'
   and n.user_id = keep.user_id
   and n.actor_id is not distinct from keep.actor_id
   and n.data ->> 'gameId' = keep.data ->> 'gameId'
   and n.created_at > keep.created_at;



-- ============================================================================
-- Cloud saves for games (high scores, unlocks, progress)
-- Run ONCE in the Supabase SQL Editor (safe to run again).
--
-- The sandboxed game iframe can't use localStorage directly, so the host
-- bridge mirrors it and stores key/value pairs here per player + game.
-- ============================================================================

create table if not exists public.game_saves (
  user_id uuid not null references auth.users (id) on delete cascade,
  game_id uuid not null references public.games (id) on delete cascade,
  key text not null check (char_length(key) between 1 and 200),
  value text not null default '' check (char_length(value) <= 100000),
  updated_at timestamptz not null default now(),
  primary key (user_id, game_id, key)
);

create index if not exists game_saves_game_idx
  on public.game_saves (game_id);

alter table public.game_saves enable row level security;

drop policy if exists "game_saves_read_own" on public.game_saves;
create policy "game_saves_read_own"
  on public.game_saves for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "game_saves_insert_own" on public.game_saves;
create policy "game_saves_insert_own"
  on public.game_saves for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "game_saves_update_own" on public.game_saves;
create policy "game_saves_update_own"
  on public.game_saves for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "game_saves_delete_own" on public.game_saves;
create policy "game_saves_delete_own"
  on public.game_saves for delete
  to authenticated
  using (auth.uid() = user_id);

grant select, insert, update, delete on public.game_saves to authenticated;



-- ============================================================================
-- Game code version history
-- Run ONCE in the Supabase SQL Editor (safe to run again).
--
-- Every deploy/update snapshot is kept in Supabase so a bad update or a
-- mistake in Studio can never destroy a game's code.
-- ============================================================================

create table if not exists public.game_versions (
  id bigint generated by default as identity primary key,
  game_id uuid not null references public.games (id) on delete cascade,
  version integer,
  title text,
  game_code text,
  source_code text,
  thumbnail_url text,
  hashtags text[],
  changed_by uuid,
  created_at timestamptz not null default now()
);

create index if not exists game_versions_game_idx
  on public.game_versions (game_id, created_at desc);

alter table public.game_versions enable row level security;

drop policy if exists "game_versions_creator_read" on public.game_versions;
create policy "game_versions_creator_read"
  on public.game_versions for select
  to authenticated
  using (
    exists (
      select 1 from public.games g
       where g.id = game_id and g.creator_id = auth.uid()
    )
    or public.is_moderator()
  );

grant select on public.game_versions to authenticated;

create or replace function public.archive_game_version()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.game_versions
    (game_id, version, title, game_code, source_code, thumbnail_url, hashtags, changed_by)
  values
    (new.id, new.version, new.title, new.game_code, new.source_code,
     new.thumbnail_url, new.hashtags, auth.uid());

  return new;
end;
$$;

drop trigger if exists games_archive_version on public.games;
create trigger games_archive_version
  after insert or update of game_code on public.games
  for each row execute function public.archive_game_version();

-- Keep one snapshot of every game that already exists.
insert into public.game_versions
  (game_id, version, title, game_code, source_code, thumbnail_url, hashtags)
select g.id, g.version, g.title, g.game_code, g.source_code,
       g.thumbnail_url, g.hashtags
  from public.games g
 where not exists (
   select 1 from public.game_versions v where v.game_id = g.id
 );


-- ---------------------------------------------------------------------------
-- 18. PENDING AI UPDATES
--     Also available as a standalone one-time script:
--     supabase/pending-updates.sql
-- ---------------------------------------------------------------------------

create table if not exists public.game_pending_updates (
  game_id       uuid primary key references public.games (id) on delete cascade,
  code          text not null default '',
  title         text,
  description   text,
  hashtags      text[],
  template_slug text,
  version       integer not null default 1,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

alter table public.game_pending_updates enable row level security;

revoke all on public.game_pending_updates from anon, authenticated;
grant select on public.game_pending_updates to authenticated;

drop policy if exists "pending_updates_creator_read" on public.game_pending_updates;
create policy "pending_updates_creator_read"
  on public.game_pending_updates for select
  to authenticated
  using (
    exists (
      select 1 from public.games g
       where g.id = game_id
         and g.creator_id = auth.uid()
    )
  );

-- ----------------------------------------------------------------------------
-- library_publish_update: copy the pending update live, bump the version and
-- delete the pending row. Banned games stay locked.
-- ----------------------------------------------------------------------------
create or replace function public.library_publish_update(p_game_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_game public.games%rowtype;
  v_pending public.game_pending_updates%rowtype;
begin
  if auth.uid() is null or not public.is_developer() then
    raise exception 'Developer access required.' using errcode = '42501';
  end if;

  select * into v_game
    from public.games
   where id = p_game_id
     and creator_id = auth.uid()
     and status <> 'banned'
   for update;

  if not found then
    raise exception 'Game not found or locked.' using errcode = '42501';
  end if;

  select * into v_pending
    from public.game_pending_updates
   where game_id = p_game_id
   for update;

  if not found then
    raise exception 'There is no pending update for this game.' using errcode = '22023';
  end if;

  update public.games
     set game_code     = coalesce(nullif(v_pending.code, ''), game_code),
         title         = coalesce(nullif(trim(v_pending.title), ''), title),
         description   = coalesce(v_pending.description, description),
         hashtags      = coalesce(v_pending.hashtags, hashtags),
         template_slug = coalesce(v_pending.template_slug, template_slug),
         version       = greatest(version + 1, coalesce(v_pending.version, 0))
   where id = p_game_id;

  delete from public.game_pending_updates where game_id = p_game_id;
end;
$$;

-- ----------------------------------------------------------------------------
-- library_apply_draft_update: drafts only. Copies the pending update into the
-- game but keeps it unpublished.
-- ----------------------------------------------------------------------------
create or replace function public.library_apply_draft_update(p_game_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_game public.games%rowtype;
  v_pending public.game_pending_updates%rowtype;
begin
  if auth.uid() is null or not public.is_developer() then
    raise exception 'Developer access required.' using errcode = '42501';
  end if;

  select * into v_game
    from public.games
   where id = p_game_id
     and creator_id = auth.uid()
     and status <> 'banned'
   for update;

  if not found then
    raise exception 'Game not found or locked.' using errcode = '42501';
  end if;

  if v_game.status <> 'draft' then
    raise exception 'Only draft games can apply an update without publishing.'
      using errcode = '22023';
  end if;

  select * into v_pending
    from public.game_pending_updates
   where game_id = p_game_id
   for update;

  if not found then
    raise exception 'There is no pending update for this game.' using errcode = '22023';
  end if;

  update public.games
     set game_code     = coalesce(nullif(v_pending.code, ''), game_code),
         title         = coalesce(nullif(trim(v_pending.title), ''), title),
         description   = coalesce(v_pending.description, description),
         hashtags      = coalesce(v_pending.hashtags, hashtags),
         template_slug = coalesce(v_pending.template_slug, template_slug),
         version       = greatest(version + 1, coalesce(v_pending.version, 0))
   where id = p_game_id;

  delete from public.game_pending_updates where game_id = p_game_id;
end;
$$;

-- ----------------------------------------------------------------------------
-- library_discard_update: throw the pending update away. Nothing live changes.
-- ----------------------------------------------------------------------------
create or replace function public.library_discard_update(p_game_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.is_developer() then
    raise exception 'Developer access required.' using errcode = '42501';
  end if;

  if not exists (
    select 1 from public.games
     where id = p_game_id
       and creator_id = auth.uid()
       and status <> 'banned'
  ) then
    raise exception 'Game not found or locked.' using errcode = '42501';
  end if;

  delete from public.game_pending_updates where game_id = p_game_id;

  if not found then
    raise exception 'There is no pending update for this game.' using errcode = '22023';
  end if;
end;
$$;

revoke all on function public.library_publish_update(uuid) from public;
revoke all on function public.library_apply_draft_update(uuid) from public;
revoke all on function public.library_discard_update(uuid) from public;

grant execute on function public.library_publish_update(uuid) to authenticated;
grant execute on function public.library_apply_draft_update(uuid) to authenticated;
grant execute on function public.library_discard_update(uuid) to authenticated;



-- ---------------------------------------------------------------------------
-- 19. FEED ALGORITHM V2 (interaction events, geo + daily stats)
--     Also available as a standalone one-time script:
--     supabase/feed-algorithm.sql
-- ---------------------------------------------------------------------------

-- 1. VIEWER GEO / LOCALE ON PROFILES ----------------------------------------
alter table public.profiles
  add column if not exists country_code text,
  add column if not exists locale text,
  add column if not exists timezone text;


-- 2. FEED EVENTS -------------------------------------------------------------
create table if not exists public.feed_events (
  id             bigint generated always as identity primary key,
  user_id        uuid references public.profiles (id) on delete set null,
  anon_id        text,
  game_id        uuid not null references public.games (id) on delete cascade,
  creator_id     uuid references public.profiles (id) on delete cascade,
  event_type     text not null check (event_type in (
                   'impression', 'open', 'play_time', 'complete',
                   'like', 'unlike', 'save', 'unsave',
                   'comment', 'share', 'skip',
                   'not_interested', 'hide_creator', 'report'
                 )),
  dwell_ms       integer not null default 0 check (dwell_ms >= 0),
  value          numeric(12,3) not null default 0,
  country_code   text,
  locale         text,
  timezone       text,
  device         text,
  session_id     text,
  rank_position  integer,
  refresh_seed   text,
  source         text not null default 'feed',
  created_at     timestamptz not null default now()
);

create index if not exists feed_events_user_recent_idx
  on public.feed_events (user_id, created_at desc)
  where user_id is not null;

create index if not exists feed_events_anon_recent_idx
  on public.feed_events (anon_id, created_at desc)
  where anon_id is not null;

create index if not exists feed_events_game_type_idx
  on public.feed_events (game_id, event_type, created_at desc);

create index if not exists feed_events_country_game_idx
  on public.feed_events (country_code, game_id, created_at desc)
  where country_code is not null;

create index if not exists feed_events_created_idx
  on public.feed_events (created_at desc);

alter table public.feed_events enable row level security;
revoke all on public.feed_events from anon, authenticated;


-- 3. ROLLUP TABLES -----------------------------------------------------------
create table if not exists public.game_daily_stats (
  game_id        uuid not null references public.games (id) on delete cascade,
  stat_day       date not null,
  impressions    integer not null default 0,
  opens          integer not null default 0,
  skips          integer not null default 0,
  plays          integer not null default 0,
  completions    integer not null default 0,
  active_seconds bigint not null default 0,
  likes          integer not null default 0,
  unlikes        integer not null default 0,
  saves          integer not null default 0,
  comments       integer not null default 0,
  shares         integer not null default 0,
  reports        integer not null default 0,
  not_interested integer not null default 0,
  updated_at     timestamptz not null default now(),
  primary key (game_id, stat_day)
);

create index if not exists game_daily_stats_day_idx
  on public.game_daily_stats (stat_day desc);

create table if not exists public.game_country_stats (
  game_id        uuid not null references public.games (id) on delete cascade,
  country_code   text not null,
  impressions    integer not null default 0,
  opens          integer not null default 0,
  plays          integer not null default 0,
  completions    integer not null default 0,
  skips          integer not null default 0,
  active_seconds bigint not null default 0,
  likes          integer not null default 0,
  saves          integer not null default 0,
  updated_at     timestamptz not null default now(),
  primary key (game_id, country_code)
);

alter table public.game_daily_stats enable row level security;
alter table public.game_country_stats enable row level security;
revoke all on public.game_daily_stats from anon, authenticated;
revoke all on public.game_country_stats from anon, authenticated;


-- 4. RECORD A FEED EVENT -----------------------------------------------------
create or replace function public.record_feed_event(
  p_game_id uuid,
  p_event_type text,
  p_anon_id text default null,
  p_dwell_ms integer default 0,
  p_value numeric default 0,
  p_country_code text default null,
  p_locale text default null,
  p_timezone text default null,
  p_device text default null,
  p_session_id text default null,
  p_rank_position integer default null,
  p_refresh_seed text default null,
  p_source text default 'feed'
)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_user    uuid := auth.uid();
  v_anon    text := nullif(left(trim(coalesce(p_anon_id, '')), 80), '');
  v_type    text := lower(trim(coalesce(p_event_type, '')));
  v_country text := upper(nullif(left(trim(coalesce(p_country_code, '')), 2), ''));
  v_locale  text := nullif(left(trim(coalesce(p_locale, '')), 20), '');
  v_tz      text := nullif(left(trim(coalesce(p_timezone, '')), 60), '');
  v_device  text := nullif(left(trim(coalesce(p_device, '')), 20), '');
  v_session text := nullif(left(trim(coalesce(p_session_id, '')), 80), '');
  v_seed    text := nullif(left(trim(coalesce(p_refresh_seed, '')), 80), '');
  v_source  text := coalesce(nullif(left(trim(coalesce(p_source, '')), 30), ''), 'feed');
  v_game    public.games%rowtype;
  v_day     date := (now() at time zone 'utc')::date;
  v_dwell   integer := greatest(0, least(coalesce(p_dwell_ms, 0), 600000));
  v_seconds integer := greatest(0, least(round(coalesce(p_value, 0))::integer, 3600));
begin
  if v_type not in (
    'impression', 'open', 'play_time', 'complete',
    'like', 'unlike', 'save', 'unsave',
    'comment', 'share', 'skip',
    'not_interested', 'hide_creator', 'report'
  ) then
    raise exception 'Invalid feed event type.' using errcode = '22023';
  end if;

  if v_user is null and v_anon is null then
    return;
  end if;

  if v_country is not null and (v_country !~ '^[A-Z]{2}$' or v_country in ('XX', 'T1')) then
    v_country := null;
  end if;

  select * into v_game
    from public.games
   where id = p_game_id
     and status = 'published'
     and not is_banned;

  if not found then
    return;
  end if;

  insert into public.feed_events (
    user_id, anon_id, game_id, creator_id, event_type, dwell_ms, value,
    country_code, locale, timezone, device, session_id, rank_position,
    refresh_seed, source
  ) values (
    v_user, v_anon, p_game_id, v_game.creator_id, v_type, v_dwell,
    case when v_type = 'play_time' then v_seconds else 0 end,
    v_country, v_locale, v_tz, v_device, v_session,
    case when p_rank_position is null then null
         else least(greatest(p_rank_position, 0), 100000) end,
    v_seed, v_source
  );

  if v_user is not null then
    update public.profiles
       set country_code = coalesce(country_code, v_country),
           locale = coalesce(v_locale, locale),
           timezone = coalesce(v_tz, timezone)
     where id = v_user;
  end if;

  insert into public.game_daily_stats (game_id, stat_day)
  values (p_game_id, v_day)
  on conflict (game_id, stat_day) do nothing;

  update public.game_daily_stats
     set impressions = impressions + case when v_type = 'impression' then 1 else 0 end,
         opens = opens + case when v_type = 'open' then 1 else 0 end,
         skips = skips + case when v_type = 'skip' then 1 else 0 end,
         plays = plays + case when v_type = 'play_time' and v_seconds > 0 then 1 else 0 end,
         completions = completions + case when v_type = 'complete' then 1 else 0 end,
         active_seconds = active_seconds + case when v_type = 'play_time' then v_seconds else 0 end,
         likes = likes + case when v_type = 'like' then 1 else 0 end,
         unlikes = unlikes + case when v_type = 'unlike' then 1 else 0 end,
         saves = saves + case when v_type = 'save' then 1 else 0 end,
         comments = comments + case when v_type = 'comment' then 1 else 0 end,
         shares = shares + case when v_type = 'share' then 1 else 0 end,
         reports = reports + case when v_type = 'report' then 1 else 0 end,
         not_interested = not_interested + case when v_type = 'not_interested' then 1 else 0 end,
         updated_at = now()
   where game_id = p_game_id
     and stat_day = v_day;

  if v_country is not null then
    insert into public.game_country_stats (game_id, country_code)
    values (p_game_id, v_country)
    on conflict (game_id, country_code) do nothing;

    update public.game_country_stats
       set impressions = impressions + case when v_type = 'impression' then 1 else 0 end,
           opens = opens + case when v_type = 'open' then 1 else 0 end,
           plays = plays + case when v_type = 'play_time' and v_seconds > 0 then 1 else 0 end,
           completions = completions + case when v_type = 'complete' then 1 else 0 end,
           skips = skips + case when v_type = 'skip' then 1 else 0 end,
           active_seconds = active_seconds + case when v_type = 'play_time' then v_seconds else 0 end,
           likes = likes + case when v_type = 'like' then 1 else 0 end,
           saves = saves + case when v_type = 'save' then 1 else 0 end,
           updated_at = now()
     where game_id = p_game_id
       and country_code = v_country;
  end if;
end;
$$;

revoke all on function public.record_feed_event(
  uuid, text, text, integer, numeric, text, text, text, text, text, integer, text, text
) from public;
grant execute on function public.record_feed_event(
  uuid, text, text, integer, numeric, text, text, text, text, text, integer, text, text
) to anon, authenticated;


-- 5. VIEWER SIGNALS ----------------------------------------------------------
drop function if exists public.viewer_feed_signals(text);

create function public.viewer_feed_signals(p_anon_id text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_user     uuid := auth.uid();
  v_anon     text := nullif(left(trim(coalesce(p_anon_id, '')), 80), '');
  v_country  text;
  v_locale   text;
  v_timezone text;
  v_likes    jsonb;
  v_saves    jsonb;
  v_comments jsonb;
  v_plays    jsonb;
  v_history  jsonb;
  v_events   jsonb;
begin
  if v_user is null and v_anon is null then
    return jsonb_build_object('authenticated', false);
  end if;

  if v_user is not null then
    select country_code, locale, timezone
      into v_country, v_locale, v_timezone
      from public.profiles
     where id = v_user;
  end if;

  select coalesce(
           jsonb_agg(
             jsonb_build_object('gameId', t.game_id, 'at', t.created_at)
             order by t.created_at desc
           ),
           '[]'::jsonb
         )
    into v_likes
    from (
      select game_id, created_at
        from public.game_likes
       where v_user is not null and user_id = v_user
       order by created_at desc
       limit 200
    ) t;

  select coalesce(
           jsonb_agg(
             jsonb_build_object('gameId', t.game_id, 'at', t.created_at)
             order by t.created_at desc
           ),
           '[]'::jsonb
         )
    into v_saves
    from (
      select game_id, created_at
        from public.saved_games
       where v_user is not null and user_id = v_user
       order by created_at desc
       limit 200
    ) t;

  select coalesce(
           jsonb_agg(
             jsonb_build_object('gameId', t.game_id, 'count', t.cnt, 'lastAt', t.last_at)
             order by t.last_at desc
           ),
           '[]'::jsonb
         )
    into v_comments
    from (
      select game_id, count(*) as cnt, max(created_at) as last_at
        from public.game_comments
       where v_user is not null and user_id = v_user
       group by game_id
       order by max(created_at) desc
       limit 100
    ) t;

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'gameId', t.game_id,
               'sessions', t.sessions,
               'seconds', t.seconds,
               'maxSeconds', t.max_seconds,
               'lastPlayedAt', t.last_played_at
             )
             order by t.last_played_at desc
           ),
           '[]'::jsonb
         )
    into v_plays
    from (
      select game_id,
             count(*)::int as sessions,
             coalesce(sum(last_active_seconds), 0)::bigint as seconds,
             coalesce(max(last_active_seconds), 0)::int as max_seconds,
             max(updated_at) as last_played_at
        from public.game_play_sessions
       where v_user is not null and user_id = v_user
       group by game_id
       order by max(updated_at) desc
       limit 150
    ) t;

  select coalesce(
           jsonb_agg(
             jsonb_build_object('gameId', t.game_id, 'seenAt', t.seen_at)
             order by t.seen_at desc
           ),
           '[]'::jsonb
         )
    into v_history
    from (
      select game_id, seen_at
        from public.feed_history
       where v_user is not null and user_id = v_user
       order by seen_at desc
       limit 200
    ) t;

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'gameId', e.game_id,
               'type', e.event_type,
               'dwellMs', e.dwell_ms,
               'value', e.value,
               'at', e.created_at,
               'sessionId', e.session_id,
               'rank', e.rank_position
             )
             order by e.created_at desc
           ),
           '[]'::jsonb
         )
    into v_events
    from (
      select game_id, event_type, dwell_ms, value, created_at, session_id, rank_position
        from public.feed_events
       where (v_user is not null and user_id = v_user)
          or (v_anon is not null and anon_id = v_anon)
       order by created_at desc
       limit 500
    ) e;

  return jsonb_build_object(
    'authenticated', v_user is not null,
    'country', v_country,
    'locale', v_locale,
    'timezone', v_timezone,
    'likes', v_likes,
    'saves', v_saves,
    'comments', v_comments,
    'plays', v_plays,
    'history', v_history,
    'events', v_events
  );
end;
$$;

revoke all on function public.viewer_feed_signals(text) from public;
grant execute on function public.viewer_feed_signals(text) to anon, authenticated;


-- 6. CANDIDATE RPC (extended with trending + country stats) ------------------
drop function if exists public.feed_candidates();
drop function if exists public.feed_candidates(text, text);

create function public.feed_candidates(
  p_country text default null,
  p_locale text default null
)
returns table (
  id uuid,
  title text,
  description text,
  hashtags text[],
  thumbnail_url text,
  game_code text,
  ad_mode text,
  likes_count integer,
  saves_count integer,
  created_at timestamptz,
  template_slug text,
  creator_id uuid,
  creator_username text,
  creator_country text,
  plays bigint,
  active_play_seconds bigint,
  replays bigint,
  impressions bigint,
  opens bigint,
  skips bigint,
  completions bigint,
  comment_count bigint,
  share_count bigint,
  recent_plays bigint,
  recent_active_seconds bigint,
  recent_opens bigint,
  recent_impressions bigint,
  recent_skips bigint,
  recent_completions bigint,
  country_impressions bigint,
  country_plays bigint,
  country_completions bigint,
  country_skips bigint,
  country_active_seconds bigint,
  country_likes bigint,
  country_saves bigint,
  report_count bigint,
  spam_report_count bigint,
  clickbait_report_count bigint
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with requested_country as (
    select case
      when upper(coalesce(trim(p_country), '')) ~ '^[A-Z]{2}$'
       and upper(trim(p_country)) not in ('XX', 'T1')
      then upper(trim(p_country))
      else null
    end as code
  ),
  lifetime as (
    select
      d.game_id,
      sum(d.impressions)::bigint as impressions,
      sum(d.opens)::bigint as opens,
      sum(d.skips)::bigint as skips,
      sum(d.plays)::bigint as plays,
      sum(d.completions)::bigint as completions,
      sum(d.likes)::bigint as likes,
      sum(d.saves)::bigint as saves,
      sum(d.comments)::bigint as comments,
      sum(d.shares)::bigint as shares
    from public.game_daily_stats d
    group by d.game_id
  ),
  recent as (
    select
      d.game_id,
      sum(d.plays)::bigint as plays,
      sum(d.active_seconds)::bigint as active_seconds,
      sum(d.opens)::bigint as opens,
      sum(d.impressions)::bigint as impressions,
      sum(d.skips)::bigint as skips,
      sum(d.completions)::bigint as completions
    from public.game_daily_stats d
    where d.stat_day >= ((now() at time zone 'utc')::date - 7)
    group by d.game_id
  ),
  country_stats as (
    select
      c.game_id,
      c.impressions,
      c.plays,
      c.completions,
      c.skips,
      c.active_seconds,
      c.likes,
      c.saves
    from public.game_country_stats c
    join requested_country rc on rc.code = c.country_code
  ),
  comment_stats as (
    select cm.game_id, count(*)::bigint as comment_count
      from public.game_comments cm
     group by cm.game_id
  ),
  report_stats as (
    select
      r.game_id,
      count(*)::bigint as report_count,
      count(*) filter (where r.reason = 'spam')::bigint as spam_report_count,
      count(*) filter (where r.reason = 'clickbait')::bigint as clickbait_report_count
    from public.game_reports r
    group by r.game_id
  )
  select
    g.id,
    g.title,
    g.description,
    g.hashtags,
    g.thumbnail_url,
    g.game_code,
    g.ad_mode,
    g.likes_count,
    g.saves_count,
    g.created_at,
    g.template_slug,
    g.creator_id,
    p.username,
    p.country_code,
    coalesce(s.plays, 0)::bigint,
    coalesce(s.active_play_seconds, 0)::bigint,
    coalesce(s.replays, 0)::bigint,
    coalesce(lt.impressions, 0)::bigint,
    coalesce(lt.opens, 0)::bigint,
    coalesce(lt.skips, 0)::bigint,
    coalesce(lt.completions, 0)::bigint,
    coalesce(cm.comment_count, 0)::bigint,
    coalesce(lt.shares, 0)::bigint,
    coalesce(rc.plays, 0)::bigint,
    coalesce(rc.active_seconds, 0)::bigint,
    coalesce(rc.opens, 0)::bigint,
    coalesce(rc.impressions, 0)::bigint,
    coalesce(rc.skips, 0)::bigint,
    coalesce(rc.completions, 0)::bigint,
    coalesce(cs.impressions, 0)::bigint,
    coalesce(cs.plays, 0)::bigint,
    coalesce(cs.completions, 0)::bigint,
    coalesce(cs.skips, 0)::bigint,
    coalesce(cs.active_seconds, 0)::bigint,
    coalesce(cs.likes, 0)::bigint,
    coalesce(cs.saves, 0)::bigint,
    coalesce(rs.report_count, 0)::bigint,
    coalesce(rs.spam_report_count, 0)::bigint,
    coalesce(rs.clickbait_report_count, 0)::bigint
  from public.games g
  left join public.profiles p on p.id = g.creator_id
  left join public.game_play_stats s on s.game_id = g.id
  left join lifetime lt on lt.game_id = g.id
  left join recent rc on rc.game_id = g.id
  left join country_stats cs on cs.game_id = g.id
  left join comment_stats cm on cm.game_id = g.id
  left join report_stats rs on rs.game_id = g.id
  where g.status = 'published'
    and g.is_published
    and not g.is_banned
    and g.aspect_ratio = '9:16'
$$;

revoke all on function public.feed_candidates(text, text) from public;
grant execute on function public.feed_candidates(text, text) to anon, authenticated;


-- ---------------------------------------------------------------------------
-- 20. SAFETY BATCH (rate limits, user/message reports, request spam)
--     Also available as a standalone one-time script:
--     supabase/safety-batch.sql
-- ---------------------------------------------------------------------------

-- ============================================================================
-- ForgeVyn safety batch — server-enforced rate limits, user/message reports,
-- moderation queues and message-request spam protection.
-- Run ONCE in the Supabase SQL Editor (safe to run again).
-- ============================================================================


-- 1. RATE LIMITS -------------------------------------------------------------
create table if not exists public.rate_limits (
  id                 uuid primary key default gen_random_uuid(),
  user_id            uuid not null references auth.users (id) on delete cascade,
  action             text not null,
  window_start       timestamptz not null,
  short_window_start timestamptz not null,
  created_at         timestamptz not null default now()
);

create index if not exists rate_limits_user_action_window_idx
  on public.rate_limits (user_id, action, window_start desc);

create index if not exists rate_limits_cleanup_idx
  on public.rate_limits (created_at);

alter table public.rate_limits enable row level security;
revoke all on public.rate_limits from anon, authenticated;

/**
 * Count a user's actions in fixed short + daily windows and raise a friendly
 * error when either limit is exceeded. Called only from security-definer code.
 */
create or replace function public.check_rate_limit(p_action text)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_user         uuid := auth.uid();
  v_now          timestamptz := now();
  v_day          timestamptz;
  v_short        timestamptz;
  v_short_limit  integer;
  v_day_limit    integer;
  v_short_count  integer;
  v_day_count    integer;
  v_created      timestamptz;
begin
  if v_user is null then
    raise exception 'Sign in to continue.' using errcode = '42501';
  end if;

  v_day := date_trunc('day', v_now);

  case p_action
    when 'click' then
      v_short := date_trunc('hour', v_now) +
        (floor(extract(minute from v_now) / 10) * 10 || ' minutes')::interval;
      v_short_limit := 30;
      v_day_limit := 200;
    when 'message' then
      v_short := date_trunc('minute', v_now);
      v_short_limit := 30;
      v_day_limit := 500;
    when 'message_request' then
      v_short := date_trunc('hour', v_now);
      v_short_limit := 5;
      v_day_limit := 20;
    when 'report' then
      v_short := date_trunc('hour', v_now);
      v_short_limit := 5;
      v_day_limit := 20;
    else
      raise exception 'Unknown rate-limited action.' using errcode = '22023';
  end case;

  select created_at into v_created from public.profiles where id = v_user;
  if v_created is not null and v_created > v_now - interval '24 hours' then
    v_day_limit := greatest(1, floor(v_day_limit / 2));
  end if;

  select count(*) into v_day_count
    from public.rate_limits
   where user_id = v_user
     and action = p_action
     and window_start = v_day;

  select count(*) into v_short_count
    from public.rate_limits
   where user_id = v_user
     and action = p_action
     and window_start = v_day
     and short_window_start = v_short;

  if v_short_count >= v_short_limit or v_day_count >= v_day_limit then
    raise exception 'You''re doing that too fast. Try again in a few minutes.' using errcode = 'P0001';
  end if;

  insert into public.rate_limits (user_id, action, window_start, short_window_start)
  values (v_user, p_action, v_day, v_short);
end;
$$;

revoke all on function public.check_rate_limit(text) from public;
grant execute on function public.check_rate_limit(text) to authenticated;

/** Remove old rate-limit rows (call from the SQL editor or a scheduled job). */
create or replace function public.cleanup_rate_limits(
  p_older_than interval default interval '2 days'
)
returns integer
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_deleted integer;
begin
  delete from public.rate_limits
   where created_at < now() - p_older_than;
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke all on function public.cleanup_rate_limits(interval) from public;
grant execute on function public.cleanup_rate_limits(interval) to service_role;


-- 2. USER + MESSAGE REPORTS --------------------------------------------------
create table if not exists public.user_reports (
  id              uuid primary key default gen_random_uuid(),
  reporter_id     uuid not null references public.profiles (id) on delete cascade,
  reported_user_id uuid not null references public.profiles (id) on delete cascade,
  reason          text not null
                  check (reason in ('harassment','spam','hate','impersonation','inappropriate','other')),
  details         text not null default ''
                  check (char_length(details) <= 2000),
  status          text not null default 'open'
                  check (status in ('open','reviewing','resolved','dismissed')),
  created_at      timestamptz not null default now(),
  reviewed_at     timestamptz,
  reviewed_by     uuid references public.profiles (id) on delete set null,
  constraint user_reports_no_self check (reporter_id <> reported_user_id)
);

create table if not exists public.message_reports (
  id               uuid primary key default gen_random_uuid(),
  reporter_id      uuid not null references public.profiles (id) on delete cascade,
  message_id       uuid not null references public.messages (id) on delete cascade,
  conversation_id  uuid not null references public.conversations (id) on delete cascade,
  reported_user_id uuid not null references public.profiles (id) on delete cascade,
  reported_text    text not null default ''
                   check (char_length(reported_text) <= 2000),
  reason           text not null
                   check (reason in ('harassment','spam','hate','impersonation','inappropriate','other')),
  details          text not null default ''
                   check (char_length(details) <= 2000),
  status           text not null default 'open'
                   check (status in ('open','reviewing','resolved','dismissed')),
  created_at       timestamptz not null default now(),
  reviewed_at      timestamptz,
  reviewed_by      uuid references public.profiles (id) on delete set null,
  constraint message_reports_no_self check (reporter_id <> reported_user_id)
);

create index if not exists user_reports_status_idx
  on public.user_reports (status, created_at desc);
create index if not exists user_reports_target_idx
  on public.user_reports (reported_user_id, created_at desc);
create index if not exists message_reports_status_idx
  on public.message_reports (status, created_at desc);
create index if not exists message_reports_message_idx
  on public.message_reports (message_id);

-- One open report per reporter + target.
create unique index if not exists user_reports_one_open_idx
  on public.user_reports (reporter_id, reported_user_id)
  where status in ('open', 'reviewing');

create unique index if not exists message_reports_one_open_idx
  on public.message_reports (reporter_id, message_id)
  where status in ('open', 'reviewing');

alter table public.user_reports enable row level security;
alter table public.message_reports enable row level security;

revoke all on public.user_reports from anon, authenticated;
revoke all on public.message_reports from anon, authenticated;
grant select, insert on public.user_reports to authenticated;
grant select, insert, update on public.user_reports to authenticated;
grant select, insert on public.message_reports to authenticated;
grant select, insert, update on public.message_reports to authenticated;

-- Reporters see and insert only their own reports; moderators see and act on all.
drop policy if exists "user_reports_insert_own" on public.user_reports;
create policy "user_reports_insert_own"
  on public.user_reports for insert to authenticated
  with check (reporter_id = auth.uid() and status = 'open');

drop policy if exists "user_reports_read_own" on public.user_reports;
create policy "user_reports_read_own"
  on public.user_reports for select to authenticated
  using (reporter_id = auth.uid() or public.is_moderator());

drop policy if exists "user_reports_update_moderator" on public.user_reports;
create policy "user_reports_update_moderator"
  on public.user_reports for update to authenticated
  using (public.is_moderator())
  with check (public.is_moderator());

drop policy if exists "message_reports_insert_own" on public.message_reports;
create policy "message_reports_insert_own"
  on public.message_reports for insert to authenticated
  with check (reporter_id = auth.uid() and status = 'open');

drop policy if exists "message_reports_read_own" on public.message_reports;
create policy "message_reports_read_own"
  on public.message_reports for select to authenticated
  using (reporter_id = auth.uid() or public.is_moderator());

drop policy if exists "message_reports_update_moderator" on public.message_reports;
create policy "message_reports_update_moderator"
  on public.message_reports for update to authenticated
  using (public.is_moderator())
  with check (public.is_moderator());


-- 3. REPORT + MESSAGE RATE LIMIT TRIGGERS ------------------------------------
create or replace function public.rate_limit_report_insert()
returns trigger
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
begin
  if new.reporter_id is distinct from auth.uid() then
    raise exception 'You can only report as yourself.' using errcode = '42501';
  end if;

  perform public.check_rate_limit('report');
  return new;
end;
$$;

drop trigger if exists rate_limit_game_reports on public.game_reports;
create trigger rate_limit_game_reports
  before insert on public.game_reports
  for each row execute function public.rate_limit_report_insert();

drop trigger if exists rate_limit_user_reports on public.user_reports;
create trigger rate_limit_user_reports
  before insert on public.user_reports
  for each row execute function public.rate_limit_report_insert();

drop trigger if exists rate_limit_message_reports on public.message_reports;
create trigger rate_limit_message_reports
  before insert on public.message_reports
  for each row execute function public.rate_limit_report_insert();

create or replace function public.rate_limit_message_insert()
returns trigger
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
begin
  if new.sender_id is distinct from auth.uid() then
    raise exception 'You can only send your own messages.' using errcode = '42501';
  end if;

  perform public.check_rate_limit('message');
  return new;
end;
$$;

drop trigger if exists rate_limit_messages on public.messages;
create trigger rate_limit_messages
  before insert on public.messages
  for each row execute function public.rate_limit_message_insert();


-- 4. CLICK RATE LIMIT --------------------------------------------------------
create or replace function public.toggle_click(p_target_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_clicked boolean := false;
  v_private boolean := false;
begin
  if v_user_id is null then
    raise exception 'Sign in to click a player.' using errcode = '42501';
  end if;

  if p_target_id is null or p_target_id = v_user_id then
    raise exception 'You cannot click yourself.' using errcode = '22023';
  end if;

  if not exists (select 1 from public.profiles where id = p_target_id) then
    raise exception 'That player does not exist.' using errcode = '22023';
  end if;

  if public.is_blocked_between(v_user_id, p_target_id) then
    raise exception 'You cannot click this player.' using errcode = '42501';
  end if;

  select is_private into v_private
    from public.profiles
   where id = p_target_id;

  if coalesce(v_private, false)
     and not exists (
       select 1 from public.user_clicks
        where follower_id = p_target_id and target_id = v_user_id
     ) then
    raise exception 'This account is private.' using errcode = '42501';
  end if;

  if exists (
    select 1 from public.user_clicks
     where follower_id = v_user_id and target_id = p_target_id
  ) then
    delete from public.user_clicks
     where follower_id = v_user_id and target_id = p_target_id;
    v_clicked := false;
  else
    perform public.check_rate_limit('click');

    insert into public.user_clicks (follower_id, target_id)
    values (v_user_id, p_target_id);
    v_clicked := true;

    if exists (
      select 1 from public.user_clicks
       where follower_id = p_target_id and target_id = v_user_id
    ) then
      perform public.ensure_conversation(v_user_id, p_target_id);
    end if;
  end if;

  return v_clicked;
end;
$$;

revoke all on function public.toggle_click(uuid) from public;
grant execute on function public.toggle_click(uuid) to authenticated;


-- 5. MESSAGE REQUEST SPAM PROTECTION -----------------------------------------
alter table public.conversations
  add column if not exists request_text_hash text,
  add column if not exists request_text_at timestamptz;

create or replace function public.create_conversation_with(p_target_id uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id         uuid := auth.uid();
  v_mutual          boolean := false;
  v_private         boolean := false;
  v_requests        boolean := false;
  v_requires_request boolean;
  v_created         timestamptz;
  v_request_count   integer := 0;
begin
  if v_user_id is null then
    raise exception 'Sign in to message a player.' using errcode = '42501';
  end if;

  if p_target_id is null or p_target_id = v_user_id then
    raise exception 'Invalid chat target.' using errcode = '22023';
  end if;

  if public.is_blocked_between(v_user_id, p_target_id) then
    raise exception 'You cannot message this player.' using errcode = '42501';
  end if;

  select is_private, message_requests_enabled
    into v_private, v_requests
    from public.profiles
   where id = p_target_id;

  select exists (
    select 1
      from public.user_clicks a
      join public.user_clicks b
        on a.follower_id = v_user_id
       and a.target_id = p_target_id
       and b.follower_id = p_target_id
       and b.target_id = v_user_id
  ) into v_mutual;

  v_requires_request :=
    not coalesce(v_mutual, false)
    and (coalesce(v_private, false) or coalesce(v_requests, false));

  if v_requires_request then
    perform public.check_rate_limit('message_request');

    select created_at into v_created from public.profiles where id = v_user_id;

    select count(*) into v_request_count
      from public.conversations
     where requested_by = v_user_id
       and requested_at >= now() - interval '24 hours';

    -- Brand-new accounts get a tighter first-day request allowance.
    if v_created is not null and v_created > now() - interval '24 hours' and v_request_count >= 3 then
      raise exception 'This request looks like spam. Try a personal message or wait for them to accept.' using errcode = 'P0001';
    end if;
  end if;

  return public.ensure_conversation_ex(
    v_user_id,
    p_target_id,
    v_requires_request,
    case when v_requires_request then v_user_id else null end
  );
end;
$$;

revoke all on function public.create_conversation_with(uuid) from public;
grant execute on function public.create_conversation_with(uuid) to authenticated;

/**
 * Send the single first message of a pending request. The client sends only a
 * normalized SHA-256 hash of the plaintext — the message body stays encrypted.
 */
create or replace function public.send_request_message(
  p_conversation_id uuid,
  p_ciphertext text,
  p_iv text,
  p_text_hash text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_user        uuid := auth.uid();
  v_target      uuid;
  v_hash        text := nullif(left(coalesce(p_text_hash, ''), 64), '');
  v_same_sender integer := 0;
  v_same_target integer := 0;
  v_message_id  uuid;
begin
  if v_user is null then
    raise exception 'Sign in to send a message request.' using errcode = '42501';
  end if;

  if p_conversation_id is null or nullif(p_ciphertext, '') is null or nullif(p_iv, '') is null then
    raise exception 'Invalid message request.' using errcode = '22023';
  end if;

  if not public.can_message_in_conversation(p_conversation_id, v_user) then
    raise exception 'You can no longer message in this chat.' using errcode = '42501';
  end if;

  select cp.user_id into v_target
    from public.conversation_participants cp
   where cp.conversation_id = p_conversation_id
     and cp.user_id <> v_user
   limit 1;

  if v_hash is not null then
    select count(distinct c.id) into v_same_sender
      from public.conversations c
     where c.requested_by = v_user
       and c.request_text_hash = v_hash
       and c.request_text_at >= now() - interval '24 hours';

    if v_same_sender >= 5 then
      raise exception 'This request looks like spam. Try a personal message or wait for them to accept.' using errcode = 'P0001';
    end if;

    select count(*) into v_same_target
      from public.conversations c
      join public.conversation_participants cp
        on cp.conversation_id = c.id and cp.user_id = v_target
     where c.status = 'pending'
       and c.requested_by = v_user
       and c.request_text_hash = v_hash
       and c.id <> p_conversation_id;

    if v_same_target >= 3 then
      raise exception 'This request looks like spam. Try a personal message or wait for them to accept.' using errcode = 'P0001';
    end if;
  end if;

  -- The messages insert trigger enforces the per-minute/per-day message limit.
  insert into public.messages (conversation_id, sender_id, ciphertext, iv)
  values (p_conversation_id, v_user, p_ciphertext, p_iv)
  returning id into v_message_id;

  update public.conversations
     set request_text_hash = v_hash,
         request_text_at = now()
   where id = p_conversation_id;

  return v_message_id;
end;
$$;

revoke all on function public.send_request_message(uuid, text, text, text) from public;
grant execute on function public.send_request_message(uuid, text, text, text) to authenticated;

-- ============================================================================
-- ForgeVyn game progress (leaderboard scores) + chat polish
-- Run ONCE in the Supabase SQL Editor (safe to run again).
-- Standalone copy: supabase/game-progress-chat.sql
--
-- Adds:
--   * public.game_scores + submit_game_score() (public board, RPC-only writes)
--   * notify_message_request trigger for pending chat requests
--   * conversation_participants pinned_at / muted_at
--   * messages edited_at / reply_to_id
--   * message_hides / message_pins with owner-only RLS
--   * hide/unhide/pin/unpin + per-conversation settings + delete-for-me RPCs
--   * hide-aware messages_member_read and muted-aware unread_message_count()
-- ============================================================================


-- PART A — GAME SCORES -------------------------------------------------------

create table if not exists public.game_scores (
  game_id    uuid not null references public.games (id) on delete cascade,
  user_id    uuid not null references auth.users (id) on delete cascade,
  best_score integer not null default 0 check (best_score >= 0),
  best_level integer not null default 0 check (best_level >= 0),
  updated_at timestamptz not null default now(),
  primary key (game_id, user_id)
);

create index if not exists game_scores_game_best_score_idx
  on public.game_scores (game_id, best_score desc);

alter table public.game_scores enable row level security;

drop policy if exists "game_scores_public_read" on public.game_scores;
create policy "game_scores_public_read"
  on public.game_scores for select
  to anon, authenticated
  using (true);

-- The leaderboard is public; scores may only be written through the RPC.
revoke all on public.game_scores from anon, authenticated;
grant select on public.game_scores to anon, authenticated;

create or replace function public.submit_game_score(
  p_game_id uuid,
  p_score integer,
  p_level integer
)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_user   uuid := auth.uid();
  v_score  integer;
  v_level  integer;
  v_public boolean;
begin
  if v_user is null then
    raise exception 'Sign in to save a score.' using errcode = '42501';
  end if;

  if p_game_id is null then
    raise exception 'Invalid game.' using errcode = '22023';
  end if;

  select exists (
    select 1
      from public.games
     where id = p_game_id
       and status = 'published'
  ) into v_public;

  if not v_public then
    raise exception 'This game is not available.' using errcode = '22023';
  end if;

  -- Clamp absurd client values instead of rejecting the whole submission.
  v_score := least(greatest(coalesce(p_score, 0), 0), 1000000000);
  v_level := least(greatest(coalesce(p_level, 0), 0), 100000);

  insert into public.game_scores (game_id, user_id, best_score, best_level)
  values (p_game_id, v_user, v_score, v_level)
  on conflict (game_id, user_id) do update
     set best_score = greatest(public.game_scores.best_score, excluded.best_score),
         best_level = greatest(public.game_scores.best_level, excluded.best_level),
         updated_at = case
           when excluded.best_score > public.game_scores.best_score
             or excluded.best_level > public.game_scores.best_level
           then now()
           else public.game_scores.updated_at
         end;
end;
$$;

revoke all on function public.submit_game_score(uuid, integer, integer) from public;
grant execute on function public.submit_game_score(uuid, integer, integer) to authenticated;


-- PART B — PENDING MESSAGE REQUEST NOTIFICATION -----------------------------

create or replace function public.notify_message_request()
returns trigger
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_other    uuid;
  v_username text;
begin
  if new.requested_by is null then
    return null;
  end if;

  select cp.user_id
    into v_other
    from public.conversation_participants cp
   where cp.conversation_id = new.id
     and cp.user_id <> new.requested_by
   limit 1;

  if v_other is null then
    return null;
  end if;

  select username into v_username
    from public.profiles
   where id = new.requested_by;

  -- insert_notification is service_role-only; this security definer trigger
  -- function is owned by postgres and may call it directly. No email is sent.
  perform public.insert_notification(
    p_user_id  := v_other,
    p_type     := 'message_request',
    p_title    := 'New message request',
    p_body     := coalesce('@' || v_username, 'Someone') || ' wants to message you.',
    p_data     := jsonb_build_object(
      'conversationId', new.id,
      'actorId', new.requested_by
    ),
    p_actor_id := new.requested_by
  );

  return null;
end;
$$;

drop trigger if exists notify_message_request on public.conversations;
-- Deferred so conversation_participants rows exist before the notification is
-- created (ensure_conversation_ex inserts the conversation first).
create constraint trigger notify_message_request
  after insert on public.conversations
  deferrable initially deferred
  for each row when (new.status = 'pending')
  execute function public.notify_message_request();


-- PART C1 — NEW COLUMNS AND TABLES ------------------------------------------

alter table public.conversation_participants
  add column if not exists pinned_at timestamptz,
  add column if not exists muted_at timestamptz;

alter table public.messages
  add column if not exists edited_at timestamptz,
  add column if not exists reply_to_id uuid references public.messages (id) on delete set null;

-- Created before the messages_member_read policy that references message_hides.
create table if not exists public.message_hides (
  message_id uuid not null references public.messages (id) on delete cascade,
  user_id    uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (message_id, user_id)
);

create table if not exists public.message_pins (
  message_id uuid not null references public.messages (id) on delete cascade,
  user_id    uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (message_id, user_id)
);


-- PART C2 — ROW LEVEL SECURITY AND GRANTS -----------------------------------

-- "participants_member_read" is left intact so chat peers remain visible;
-- these policies add direct read/update access to a user's own row.
drop policy if exists "participants_own_read" on public.conversation_participants;
create policy "participants_own_read"
  on public.conversation_participants for select
  to authenticated
  using (user_id = auth.uid());

drop policy if exists "participants_own_update" on public.conversation_participants;
create policy "participants_own_update"
  on public.conversation_participants for update
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

grant select, update on public.conversation_participants to authenticated;

-- Hidden messages disappear only for the user who hid them.
drop policy if exists "messages_member_read" on public.messages;
create policy "messages_member_read"
  on public.messages for select
  to authenticated
  using (
    public.is_conversation_member(conversation_id)
    and not exists (
      select 1
        from public.message_hides h
       where h.message_id = messages.id
         and h.user_id = auth.uid()
    )
  );

drop policy if exists "messages_sender_update" on public.messages;
create policy "messages_sender_update"
  on public.messages for update
  to authenticated
  using (sender_id = auth.uid())
  with check (sender_id = auth.uid());

grant select, insert, update on public.messages to authenticated;

alter table public.message_hides enable row level security;

drop policy if exists "message_hides_own_read" on public.message_hides;
create policy "message_hides_own_read"
  on public.message_hides for select
  to authenticated
  using (user_id = auth.uid());

drop policy if exists "message_hides_own_insert" on public.message_hides;
create policy "message_hides_own_insert"
  on public.message_hides for insert
  to authenticated
  with check (user_id = auth.uid());

drop policy if exists "message_hides_own_delete" on public.message_hides;
create policy "message_hides_own_delete"
  on public.message_hides for delete
  to authenticated
  using (user_id = auth.uid());

revoke all on public.message_hides from anon, authenticated;
grant select, insert, delete on public.message_hides to authenticated;

alter table public.message_pins enable row level security;

drop policy if exists "message_pins_own_read" on public.message_pins;
create policy "message_pins_own_read"
  on public.message_pins for select
  to authenticated
  using (user_id = auth.uid());

drop policy if exists "message_pins_own_insert" on public.message_pins;
create policy "message_pins_own_insert"
  on public.message_pins for insert
  to authenticated
  with check (user_id = auth.uid());

drop policy if exists "message_pins_own_delete" on public.message_pins;
create policy "message_pins_own_delete"
  on public.message_pins for delete
  to authenticated
  using (user_id = auth.uid());

revoke all on public.message_pins from anon, authenticated;
grant select, insert, delete on public.message_pins to authenticated;


-- PART C3 — MEMBER-ONLY RPCS -------------------------------------------------

create or replace function public.hide_message(p_message_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_user         uuid := auth.uid();
  v_conversation uuid;
begin
  if v_user is null then
    raise exception 'Sign in to manage messages.' using errcode = '42501';
  end if;

  select conversation_id into v_conversation
    from public.messages
   where id = p_message_id;

  if v_conversation is null then
    raise exception 'Message not found.' using errcode = '22023';
  end if;

  if not public.is_conversation_member(v_conversation) then
    raise exception 'You are not in this conversation.' using errcode = '42501';
  end if;

  insert into public.message_hides (message_id, user_id)
  values (p_message_id, v_user)
  on conflict do nothing;
end;
$$;

revoke all on function public.hide_message(uuid) from public;
grant execute on function public.hide_message(uuid) to authenticated;

create or replace function public.unhide_message(p_message_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_user         uuid := auth.uid();
  v_conversation uuid;
begin
  if v_user is null then
    raise exception 'Sign in to manage messages.' using errcode = '42501';
  end if;

  select conversation_id into v_conversation
    from public.messages
   where id = p_message_id;

  if v_conversation is null then
    raise exception 'Message not found.' using errcode = '22023';
  end if;

  if not public.is_conversation_member(v_conversation) then
    raise exception 'You are not in this conversation.' using errcode = '42501';
  end if;

  delete from public.message_hides
   where message_id = p_message_id
     and user_id = v_user;
end;
$$;

revoke all on function public.unhide_message(uuid) from public;
grant execute on function public.unhide_message(uuid) to authenticated;

create or replace function public.pin_message(p_message_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_user         uuid := auth.uid();
  v_conversation uuid;
begin
  if v_user is null then
    raise exception 'Sign in to manage messages.' using errcode = '42501';
  end if;

  select conversation_id into v_conversation
    from public.messages
   where id = p_message_id;

  if v_conversation is null then
    raise exception 'Message not found.' using errcode = '22023';
  end if;

  if not public.is_conversation_member(v_conversation) then
    raise exception 'You are not in this conversation.' using errcode = '42501';
  end if;

  insert into public.message_pins (message_id, user_id)
  values (p_message_id, v_user)
  on conflict do nothing;
end;
$$;

revoke all on function public.pin_message(uuid) from public;
grant execute on function public.pin_message(uuid) to authenticated;

create or replace function public.unpin_message(p_message_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_user         uuid := auth.uid();
  v_conversation uuid;
begin
  if v_user is null then
    raise exception 'Sign in to manage messages.' using errcode = '42501';
  end if;

  select conversation_id into v_conversation
    from public.messages
   where id = p_message_id;

  if v_conversation is null then
    raise exception 'Message not found.' using errcode = '22023';
  end if;

  if not public.is_conversation_member(v_conversation) then
    raise exception 'You are not in this conversation.' using errcode = '42501';
  end if;

  delete from public.message_pins
   where message_id = p_message_id
     and user_id = v_user;
end;
$$;

revoke all on function public.unpin_message(uuid) from public;
grant execute on function public.unpin_message(uuid) to authenticated;

create or replace function public.delete_conversation_for_me(p_conversation_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then
    raise exception 'Sign in to manage chats.' using errcode = '42501';
  end if;

  if not public.is_conversation_member(p_conversation_id) then
    raise exception 'You are not in this conversation.' using errcode = '42501';
  end if;

  delete from public.conversation_participants
   where conversation_id = p_conversation_id
     and user_id = v_user;

  if not exists (
    select 1
      from public.conversation_participants
     where conversation_id = p_conversation_id
  ) then
    delete from public.conversations
     where id = p_conversation_id;
  end if;
end;
$$;

revoke all on function public.delete_conversation_for_me(uuid) from public;
grant execute on function public.delete_conversation_for_me(uuid) to authenticated;

create or replace function public.my_conversation_settings()
returns table (
  conversation_id uuid,
  pinned_at timestamptz,
  muted_at timestamptz
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select cp.conversation_id, cp.pinned_at, cp.muted_at
    from public.conversation_participants cp
   where cp.user_id = auth.uid()
$$;

revoke all on function public.my_conversation_settings() from public;
grant execute on function public.my_conversation_settings() to authenticated;

create or replace function public.set_conversation_pinned(
  p_conversation_id uuid,
  p_pinned boolean
)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then
    raise exception 'Sign in to manage chats.' using errcode = '42501';
  end if;

  if not public.is_conversation_member(p_conversation_id) then
    raise exception 'You are not in this conversation.' using errcode = '42501';
  end if;

  update public.conversation_participants
     set pinned_at = case when coalesce(p_pinned, false) then now() else null end
   where conversation_id = p_conversation_id
     and user_id = v_user;
end;
$$;

revoke all on function public.set_conversation_pinned(uuid, boolean) from public;
grant execute on function public.set_conversation_pinned(uuid, boolean) to authenticated;

create or replace function public.set_conversation_muted(
  p_conversation_id uuid,
  p_muted boolean
)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then
    raise exception 'Sign in to manage chats.' using errcode = '42501';
  end if;

  if not public.is_conversation_member(p_conversation_id) then
    raise exception 'You are not in this conversation.' using errcode = '42501';
  end if;

  update public.conversation_participants
     set muted_at = case when coalesce(p_muted, false) then now() else null end
   where conversation_id = p_conversation_id
     and user_id = v_user;
end;
$$;

revoke all on function public.set_conversation_muted(uuid, boolean) from public;
grant execute on function public.set_conversation_muted(uuid, boolean) to authenticated;


-- PART C4 — MUTED-AWARE UNREAD BADGE ----------------------------------------

drop function if exists public.unread_message_count();

create or replace function public.unread_message_count()
returns bigint
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select count(*)
    from public.messages m
    join public.conversation_participants cp
      on cp.conversation_id = m.conversation_id
     and cp.user_id = auth.uid()
   where m.sender_id <> auth.uid()
     and m.created_at > coalesce(cp.last_read_at, 'epoch'::timestamptz)
     and (cp.muted_at is null or m.created_at > cp.muted_at)
$$;

revoke all on function public.unread_message_count() from public;
grant execute on function public.unread_message_count() to authenticated;


-- ---------------------------------------------------------------------------
-- 21. READ RECEIPTS + ACTIVE SESSIONS
--     Also available as a standalone one-time script:
--     supabase/read-receipts-sessions.sql
-- ---------------------------------------------------------------------------

-- ============================================================================
-- ForgeVyn read receipts + active sessions
-- Run ONCE in the Supabase SQL Editor (safe to run again).
--
--   * profiles.read_receipts_enabled (default on, mutual opt-out)
--   * conversation_participants.last_seen_at (separate from last_read_at)
--   * mark_conversation_read updates last_seen_at only when receipts are on
--   * peer_last_seen() returns the peer's time ONLY when both sides opted in
--   * my_active_sessions() lists only the caller's auth sessions
-- ============================================================================


-- 1. READ RECEIPTS -----------------------------------------------------------
alter table public.profiles
  add column if not exists read_receipts_enabled boolean not null default true;

alter table public.conversation_participants
  add column if not exists last_seen_at timestamptz;

create or replace function public.mark_conversation_read(p_conversation_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_receipts boolean := true;
begin
  if auth.uid() is null then
    raise exception 'Sign in to open this chat.' using errcode = '42501';
  end if;

  select coalesce(p.read_receipts_enabled, true)
    into v_receipts
    from public.profiles p
   where p.id = auth.uid();

  -- last_read_at always advances so unread counts keep working; last_seen_at
  -- is the receipt timestamp and is only exposed when receipts are enabled.
  update public.conversation_participants
     set last_read_at = now(),
         last_seen_at = case
           when coalesce(v_receipts, true) then now()
           else last_seen_at
         end
   where conversation_id = p_conversation_id
     and user_id = auth.uid();
end;
$$;

revoke all on function public.mark_conversation_read(uuid) from public;
grant execute on function public.mark_conversation_read(uuid) to authenticated;

/**
 * The peer's last seen time, but only when BOTH participants have read
 * receipts enabled. Otherwise null, so the client can never show "Seen".
 */
create or replace function public.peer_last_seen(p_conversation_id uuid)
returns timestamptz
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_user          uuid := auth.uid();
  v_my_receipts   boolean := false;
  v_peer_receipts boolean := false;
  v_peer_seen     timestamptz;
begin
  if v_user is null then
    return null;
  end if;

  if not exists (
    select 1 from public.conversation_participants
     where conversation_id = p_conversation_id and user_id = v_user
  ) then
    return null;
  end if;

  select coalesce(read_receipts_enabled, true)
    into v_my_receipts
    from public.profiles
   where id = v_user;

  if not coalesce(v_my_receipts, false) then
    return null;
  end if;

  select cp.last_seen_at, coalesce(p.read_receipts_enabled, true)
    into v_peer_seen, v_peer_receipts
    from public.conversation_participants cp
    join public.profiles p on p.id = cp.user_id
   where cp.conversation_id = p_conversation_id
     and cp.user_id <> v_user
   order by cp.joined_at
   limit 1;

  if not coalesce(v_peer_receipts, false) then
    return null;
  end if;

  return v_peer_seen;
end;
$$;

revoke all on function public.peer_last_seen(uuid) from public;
grant execute on function public.peer_last_seen(uuid) to authenticated;


-- 2. ACTIVE SESSIONS ---------------------------------------------------------
/**
 * Safe fields for the caller's own auth sessions. auth.sessions is not exposed
 * through PostgREST, so this security-definer function returns only rows where
 * user_id = auth.uid(), with no tokens or refresh secrets.
 */
create or replace function public.my_active_sessions()
returns table (
  id uuid,
  created_at timestamptz,
  updated_at timestamptz,
  user_agent text,
  ip text,
  is_current boolean
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    s.id,
    s.created_at,
    coalesce(s.updated_at, s.created_at) as updated_at,
    s.user_agent,
    s.ip::text as ip,
    coalesce(
      s.id = nullif(auth.jwt() ->> 'session_id', '')::uuid,
      false
    ) as is_current
  from auth.sessions s
  where s.user_id = auth.uid()
  order by coalesce(s.updated_at, s.created_at) desc
  limit 50;
$$;

revoke all on function public.my_active_sessions() from public;
grant execute on function public.my_active_sessions() to authenticated;


-- ---------------------------------------------------------------------------
-- 22. SIGN-IN LOCKOUT (per account)
--     Also available as a standalone one-time script:
--     supabase/mfa-lockout.sql
-- ---------------------------------------------------------------------------

-- ============================================================================
-- ForgeVyn sign-in lockout (per account)
-- Run ONCE in the Supabase SQL Editor (safe to run again).
--
-- login_attempts is written only by the server route /api/auth/sign-in with
-- the service role. Emails are hashed (SHA-256) before they ever reach the
-- database and passwords are never stored.
-- ============================================================================

create table if not exists public.login_attempts (
  id         uuid primary key default gen_random_uuid(),
  email_hash text not null,
  ip         text,
  succeeded  boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists login_attempts_email_created_idx
  on public.login_attempts (email_hash, created_at desc);

create index if not exists login_attempts_created_idx
  on public.login_attempts (created_at);

alter table public.login_attempts enable row level security;

-- No client policies: only the service role (server routes) may read or write.
revoke all on public.login_attempts from anon, authenticated;
grant all on public.login_attempts to service_role;

/** Remove attempts older than the lockout window (safe to call any time). */
create or replace function public.cleanup_login_attempts(
  p_older_than interval default interval '7 days'
)
returns integer
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_deleted integer;
begin
  delete from public.login_attempts
   where created_at < now() - p_older_than;
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke all on function public.cleanup_login_attempts(interval) from public;
grant execute on function public.cleanup_login_attempts(interval) to service_role;


-- ---------------------------------------------------------------------------
-- 23. GAME CATEGORIES, EMAIL NOTICES + ANALYTICS INDEX
--     Also available as the standalone script:
--     supabase/categories-email-analytics.sql
-- ---------------------------------------------------------------------------

-- ============================================================================
-- ForgeVyn game categories, email notification preferences and analytics index
-- Run ONCE in the Supabase SQL Editor (safe to run again).
-- Also available as the standalone script supabase/categories-email-analytics.sql.
--
-- Adds:
--   * games.category (+ validated CHECK and a partial index)
--   * feed_candidates() re-created with the new category output column
--   * profiles.email_moderation_notices / email_ban_notices
--   * game_play_stats (creator_id) index for creator analytics
-- ============================================================================


-- 1. GAME CATEGORIES ---------------------------------------------------------
alter table public.games
  add column if not exists category text;

do $$
begin
  alter table public.games
    add constraint games_category_check
    check (
      category is null
      or category in ('arcade', 'action', 'puzzle', 'runner', 'shooter', 'casual', 'strategy', 'other')
    );
exception
  when duplicate_object then null;
end
$$;

create index if not exists games_category_idx
  on public.games (category)
  where category is not null;

-- Candidate RPC re-created with `category` added to the output; the body is
-- otherwise identical to the previous definition (the return type changed, so
-- the old function must be dropped first).
drop function if exists public.feed_candidates(text, text);

create function public.feed_candidates(
  p_country text default null,
  p_locale text default null
)
returns table (
  id uuid,
  title text,
  description text,
  hashtags text[],
  thumbnail_url text,
  game_code text,
  ad_mode text,
  likes_count integer,
  saves_count integer,
  created_at timestamptz,
  template_slug text,
  category text,
  creator_id uuid,
  creator_username text,
  creator_country text,
  plays bigint,
  active_play_seconds bigint,
  replays bigint,
  impressions bigint,
  opens bigint,
  skips bigint,
  completions bigint,
  comment_count bigint,
  share_count bigint,
  recent_plays bigint,
  recent_active_seconds bigint,
  recent_opens bigint,
  recent_impressions bigint,
  recent_skips bigint,
  recent_completions bigint,
  country_impressions bigint,
  country_plays bigint,
  country_completions bigint,
  country_skips bigint,
  country_active_seconds bigint,
  country_likes bigint,
  country_saves bigint,
  report_count bigint,
  spam_report_count bigint,
  clickbait_report_count bigint
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with requested_country as (
    select case
      when upper(coalesce(trim(p_country), '')) ~ '^[A-Z]{2}$'
       and upper(trim(p_country)) not in ('XX', 'T1')
      then upper(trim(p_country))
      else null
    end as code
  ),
  lifetime as (
    select
      d.game_id,
      sum(d.impressions)::bigint as impressions,
      sum(d.opens)::bigint as opens,
      sum(d.skips)::bigint as skips,
      sum(d.plays)::bigint as plays,
      sum(d.completions)::bigint as completions,
      sum(d.likes)::bigint as likes,
      sum(d.saves)::bigint as saves,
      sum(d.comments)::bigint as comments,
      sum(d.shares)::bigint as shares
    from public.game_daily_stats d
    group by d.game_id
  ),
  recent as (
    select
      d.game_id,
      sum(d.plays)::bigint as plays,
      sum(d.active_seconds)::bigint as active_seconds,
      sum(d.opens)::bigint as opens,
      sum(d.impressions)::bigint as impressions,
      sum(d.skips)::bigint as skips,
      sum(d.completions)::bigint as completions
    from public.game_daily_stats d
    where d.stat_day >= ((now() at time zone 'utc')::date - 7)
    group by d.game_id
  ),
  country_stats as (
    select
      c.game_id,
      c.impressions,
      c.plays,
      c.completions,
      c.skips,
      c.active_seconds,
      c.likes,
      c.saves
    from public.game_country_stats c
    join requested_country rc on rc.code = c.country_code
  ),
  comment_stats as (
    select cm.game_id, count(*)::bigint as comment_count
      from public.game_comments cm
     group by cm.game_id
  ),
  report_stats as (
    select
      r.game_id,
      count(*)::bigint as report_count,
      count(*) filter (where r.reason = 'spam')::bigint as spam_report_count,
      count(*) filter (where r.reason = 'clickbait')::bigint as clickbait_report_count
    from public.game_reports r
    group by r.game_id
  )
  select
    g.id,
    g.title,
    g.description,
    g.hashtags,
    g.thumbnail_url,
    g.game_code,
    g.ad_mode,
    g.likes_count,
    g.saves_count,
    g.created_at,
    g.template_slug,
    g.category,
    g.creator_id,
    p.username,
    p.country_code,
    coalesce(s.plays, 0)::bigint,
    coalesce(s.active_play_seconds, 0)::bigint,
    coalesce(s.replays, 0)::bigint,
    coalesce(lt.impressions, 0)::bigint,
    coalesce(lt.opens, 0)::bigint,
    coalesce(lt.skips, 0)::bigint,
    coalesce(lt.completions, 0)::bigint,
    coalesce(cm.comment_count, 0)::bigint,
    coalesce(lt.shares, 0)::bigint,
    coalesce(rc.plays, 0)::bigint,
    coalesce(rc.active_seconds, 0)::bigint,
    coalesce(rc.opens, 0)::bigint,
    coalesce(rc.impressions, 0)::bigint,
    coalesce(rc.skips, 0)::bigint,
    coalesce(rc.completions, 0)::bigint,
    coalesce(cs.impressions, 0)::bigint,
    coalesce(cs.plays, 0)::bigint,
    coalesce(cs.completions, 0)::bigint,
    coalesce(cs.skips, 0)::bigint,
    coalesce(cs.active_seconds, 0)::bigint,
    coalesce(cs.likes, 0)::bigint,
    coalesce(cs.saves, 0)::bigint,
    coalesce(rs.report_count, 0)::bigint,
    coalesce(rs.spam_report_count, 0)::bigint,
    coalesce(rs.clickbait_report_count, 0)::bigint
  from public.games g
  left join public.profiles p on p.id = g.creator_id
  left join public.game_play_stats s on s.game_id = g.id
  left join lifetime lt on lt.game_id = g.id
  left join recent rc on rc.game_id = g.id
  left join country_stats cs on cs.game_id = g.id
  left join comment_stats cm on cm.game_id = g.id
  left join report_stats rs on rs.game_id = g.id
  where g.status = 'published'
    and g.is_published
    and not g.is_banned
    and g.aspect_ratio = '9:16'
$$;

revoke all on function public.feed_candidates(text, text) from public;
grant execute on function public.feed_candidates(text, text) to anon, authenticated;


-- 2. EMAIL NOTIFICATION PREFERENCES -----------------------------------------
-- No new RLS: profiles are already publicly readable and owner-updatable.
alter table public.profiles
  add column if not exists email_moderation_notices boolean not null default true;

alter table public.profiles
  add column if not exists email_ban_notices boolean not null default true;


-- 3. ANALYTICS ---------------------------------------------------------------
-- game_play_stats and games already carry the analytics data; this index just
-- makes per-creator rollups cheap.
create index if not exists game_play_stats_creator_idx
  on public.game_play_stats (creator_id);


-- ---------------------------------------------------------------------------
-- 24. WEB PUSH NOTIFICATIONS
--     Also available as a standalone one-time script:
--     supabase/web-push.sql
-- ---------------------------------------------------------------------------

-- ============================================================================
-- ForgeVyn web push notifications
-- Run ONCE in the Supabase SQL Editor (safe to run again).
--
--   * push_subscriptions (owner-only RLS) stores each device subscription
--   * message_accepted notification when a message request is accepted
--
-- Delivery is handled by /api/push/send, which is called by a Supabase
-- Database Webhook on notifications INSERT (configure it in the dashboard:
-- table public.notifications, event INSERT, URL https://forgevyn.com/api/push/send,
-- header x-push-secret: <PUSH_DISPATCH_SECRET>).
-- ============================================================================


-- 1. SUBSCRIPTIONS -----------------------------------------------------------
create table if not exists public.push_subscriptions (
  user_id    uuid not null references auth.users (id) on delete cascade,
  endpoint   text not null,
  p256dh     text not null,
  auth       text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, endpoint)
);

create index if not exists push_subscriptions_endpoint_idx
  on public.push_subscriptions (endpoint);

alter table public.push_subscriptions enable row level security;

revoke all on public.push_subscriptions from anon, authenticated;
grant select, insert, update, delete on public.push_subscriptions to authenticated;

drop policy if exists "push_subscriptions_read_own" on public.push_subscriptions;
create policy "push_subscriptions_read_own"
  on public.push_subscriptions for select
  to authenticated
  using (user_id = auth.uid());

drop policy if exists "push_subscriptions_insert_own" on public.push_subscriptions;
create policy "push_subscriptions_insert_own"
  on public.push_subscriptions for insert
  to authenticated
  with check (user_id = auth.uid());

drop policy if exists "push_subscriptions_update_own" on public.push_subscriptions;
create policy "push_subscriptions_update_own"
  on public.push_subscriptions for update
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists "push_subscriptions_delete_own" on public.push_subscriptions;
create policy "push_subscriptions_delete_own"
  on public.push_subscriptions for delete
  to authenticated
  using (user_id = auth.uid());


-- 2. ACCEPTED-CHAT NOTIFICATION ----------------------------------------------
-- Fires once when a pending request becomes accepted, so the requester gets
-- an in-app notification (and therefore a push through the webhook).
create or replace function public.notify_message_request_accepted()
returns trigger
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_requester uuid := old.requested_by;
begin
  if new.status <> 'accepted' or old.status <> 'pending' then
    return new;
  end if;

  if v_requester is null then
    return new;
  end if;

  perform public.insert_notification(
    p_user_id := v_requester,
    p_type    := 'message_accepted',
    p_title   := 'Message request accepted',
    p_body    := 'Your message request was accepted. Open the chat to say hi.',
    p_data    := jsonb_build_object('conversationId', new.id)
  );

  return new;
end;
$$;

drop trigger if exists notify_message_request_accepted on public.conversations;
create trigger notify_message_request_accepted
  after update on public.conversations
  for each row
  execute function public.notify_message_request_accepted();


-- ---------------------------------------------------------------------------
-- 25. NEW-MESSAGE PUSH NOTIFICATIONS
--     Also available as a standalone one-time script:
--     supabase/push-messages.sql
-- ---------------------------------------------------------------------------

-- ============================================================================
-- ForgeVyn new-message push notifications
-- Run ONCE in the Supabase SQL Editor (safe to run again).
--
--   * profiles.push_message_notifications (default on)
--   * pg_net trigger on public.messages INSERT → /api/push/send
--
-- Setup required once in Supabase:
--   select vault.create_secret('<PUSH_DISPATCH_SECRET>', 'push_dispatch_secret');
--   (pg_net must be enabled; the trigger silently does nothing without it.)
--
-- The trigger never sends message text: only ids and the sender's @username.
-- Pending message requests are skipped (they use the request notification).
-- ============================================================================


-- 1. PREFERENCE --------------------------------------------------------------
alter table public.profiles
  add column if not exists push_message_notifications boolean not null default true;


-- 2. NEW MESSAGE PUSH --------------------------------------------------------
create or replace function public.notify_new_message_push()
returns trigger
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_status      text;
  v_recipients  jsonb;
  v_sender_name text;
  v_secret      text;
begin
  -- Only real chats: pending requests already send a request notification.
  select c.status into v_status
    from public.conversations c
   where c.id = new.conversation_id;

  if v_status is distinct from 'accepted' then
    return new;
  end if;

  select coalesce(jsonb_agg(cp.user_id), '[]'::jsonb)
    into v_recipients
    from public.conversation_participants cp
   where cp.conversation_id = new.conversation_id
     and cp.user_id <> new.sender_id;

  if v_recipients is null or jsonb_array_length(v_recipients) = 0 then
    return new;
  end if;

  select username into v_sender_name
    from public.profiles
   where id = new.sender_id;

  -- The shared secret lives in Vault, never in this migration or the payload.
  begin
    select decrypted_secret into v_secret
      from vault.decrypted_secrets
     where name = 'push_dispatch_secret'
     limit 1;
  exception when others then
    v_secret := null;
  end;

  if v_secret is null then
    return new;
  end if;

  -- Fire-and-forget; a push problem must never break sending a message.
  begin
    perform net.http_post(
      url := 'https://forgevyn.com/api/push/send',
      body := jsonb_build_object(
        'kind', 'new_message',
        'conversationId', new.conversation_id,
        'senderId', new.sender_id,
        'recipientIds', v_recipients,
        'preview', '@' || coalesce(v_sender_name, 'player')
      ),
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-push-secret', v_secret
      ),
      timeout_milliseconds := 5000
    );
  exception when others then
    null;
  end;

  return new;
end;
$$;

drop trigger if exists notify_new_message_push on public.messages;
create trigger notify_new_message_push
  after insert on public.messages
  for each row
  execute function public.notify_new_message_push();
