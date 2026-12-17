-- ============================================================================
-- ForgeVyn feed algorithm v2 — rich interaction signals, geo + daily stats
-- Run ONCE in the Supabase SQL Editor (safe to run again).
--
-- Adds:
--   * profiles.country_code / locale / timezone (filled on first feed event)
--   * feed_events — every impression, dwell, skip, open, play time, like,
--     save, comment, share, report, "not interested" and "hide creator"
--   * game_daily_stats / game_country_stats — incrementally maintained
--     rollups used by feed_candidates() for trending + per-country affinity
--   * record_feed_event() — validated, private, security-definer write RPC
--   * viewer_feed_signals() — returns ONLY the caller's own (or their device's
--     anonymous) interaction history so the ranking can run client-side
--   * feed_candidates(p_country, p_locale) — extends the old candidate RPC
--     with comments, shares, 7-day trending and country-level stats
-- ============================================================================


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
