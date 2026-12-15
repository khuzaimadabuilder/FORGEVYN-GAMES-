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
