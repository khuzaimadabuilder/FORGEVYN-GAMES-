-- ============================================================================
-- Cloud saves for games (high scores, unlocks, progress)
-- Run ONCE in the Supabase SQL Editor (safe to run again).
--
-- The sandboxed game iframe can't use localStorage directly, so the host
-- bridge mirrors it and stores key/value pairs here per player + game.
-- ============================================================================

create table if not exists public.game_saves (
  user_id uuid not null references auth.users (id) on delete cascade,
  game_id uuid not null references public.games (id) on delete cascade,
  key text not null check (char_length(key) between 1 and 200),
  value text not null default '' check (char_length(value) <= 100000),
  updated_at timestamptz not null default now(),
  primary key (user_id, game_id, key)
);

create index if not exists game_saves_game_idx
  on public.game_saves (game_id);

alter table public.game_saves enable row level security;

drop policy if exists "game_saves_read_own" on public.game_saves;
create policy "game_saves_read_own"
  on public.game_saves for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "game_saves_insert_own" on public.game_saves;
create policy "game_saves_insert_own"
  on public.game_saves for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "game_saves_update_own" on public.game_saves;
create policy "game_saves_update_own"
  on public.game_saves for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "game_saves_delete_own" on public.game_saves;
create policy "game_saves_delete_own"
  on public.game_saves for delete
  to authenticated
  using (auth.uid() = user_id);

grant select, insert, update, delete on public.game_saves to authenticated;
