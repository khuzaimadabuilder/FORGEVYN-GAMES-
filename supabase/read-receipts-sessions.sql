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
