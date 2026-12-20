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
