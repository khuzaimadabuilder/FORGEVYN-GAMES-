-- ============================================================================
-- Seamless chat keys: remove passphrase gating.
-- Run ONCE in the Supabase SQL Editor (safe to run again).
--
-- Private keys move to an owner-only column; public keys move to a separate
-- publicly readable table so participants can still derive a shared secret.
-- ============================================================================

alter table public.user_chat_keys
  add column if not exists private_key_raw text;

-- Legacy passphrase-wrapped columns are no longer required; the public key now
-- lives in user_public_keys.
alter table public.user_chat_keys alter column public_key drop not null;
alter table public.user_chat_keys alter column private_wrapped drop not null;
alter table public.user_chat_keys alter column wrap_salt drop not null;
alter table public.user_chat_keys alter column wrap_iv drop not null;

-- Public keys are readable by authenticated players for ECDH key exchange.
create table if not exists public.user_public_keys (
  user_id uuid primary key references auth.users (id) on delete cascade,
  public_key text not null,
  created_at timestamptz not null default now()
);

alter table public.user_public_keys enable row level security;

drop policy if exists "chat_keys_public_read" on public.user_chat_keys;
drop policy if exists "chat_keys_owner_read" on public.user_chat_keys;
create policy "chat_keys_owner_read"
  on public.user_chat_keys for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "public_keys_public_read" on public.user_public_keys;
create policy "public_keys_public_read"
  on public.user_public_keys for select
  to anon, authenticated
  using (true);

drop policy if exists "public_keys_insert_own" on public.user_public_keys;
create policy "public_keys_insert_own"
  on public.user_public_keys for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "public_keys_update_own" on public.user_public_keys;
create policy "public_keys_update_own"
  on public.user_public_keys for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

revoke select on public.user_chat_keys from anon;
grant select on public.user_chat_keys to authenticated;
grant insert, update on public.user_chat_keys to authenticated;
grant select on public.user_public_keys to anon, authenticated;
grant insert, update on public.user_public_keys to authenticated;

-- Keep existing public keys so conversations continue to work.
insert into public.user_public_keys (user_id, public_key)
select user_id, public_key
  from public.user_chat_keys
 where public_key is not null
on conflict (user_id) do nothing;
