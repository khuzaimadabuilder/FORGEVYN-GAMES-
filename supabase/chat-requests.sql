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
