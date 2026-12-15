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
