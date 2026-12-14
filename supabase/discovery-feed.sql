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
