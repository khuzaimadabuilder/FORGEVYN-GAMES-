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
