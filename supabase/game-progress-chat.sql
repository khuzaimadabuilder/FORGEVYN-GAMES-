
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
