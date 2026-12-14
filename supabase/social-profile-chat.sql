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
