-- ============================================================================
-- Pending AI updates for ForgeVyn games
-- Run ONCE in the Supabase SQL Editor (safe to run again).
--
-- MCP update_game no longer overwrites the live game. It writes one pending
-- update per game here; the developer publishes, applies (drafts only) or
-- discards it from Studio → Game Library.
-- ============================================================================

create table if not exists public.game_pending_updates (
  game_id       uuid primary key references public.games (id) on delete cascade,
  code          text not null default '',
  title         text,
  description   text,
  hashtags      text[],
  template_slug text,
  version       integer not null default 1,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

alter table public.game_pending_updates enable row level security;

-- Read-only for the game's creator; only security-definer RPCs (and the MCP
-- server with the service-role key) can write pending updates.
revoke all on public.game_pending_updates from anon, authenticated;
grant select on public.game_pending_updates to authenticated;

drop policy if exists "pending_updates_creator_read" on public.game_pending_updates;
create policy "pending_updates_creator_read"
  on public.game_pending_updates for select
  to authenticated
  using (
    exists (
      select 1 from public.games g
       where g.id = game_id
         and g.creator_id = auth.uid()
    )
  );

-- ----------------------------------------------------------------------------
-- library_publish_update: copy the pending update live, bump the version and
-- delete the pending row. Banned games stay locked.
-- ----------------------------------------------------------------------------
create or replace function public.library_publish_update(p_game_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_game public.games%rowtype;
  v_pending public.game_pending_updates%rowtype;
begin
  if auth.uid() is null or not public.is_developer() then
    raise exception 'Developer access required.' using errcode = '42501';
  end if;

  select * into v_game
    from public.games
   where id = p_game_id
     and creator_id = auth.uid()
     and status <> 'banned'
   for update;

  if not found then
    raise exception 'Game not found or locked.' using errcode = '42501';
  end if;

  select * into v_pending
    from public.game_pending_updates
   where game_id = p_game_id
   for update;

  if not found then
    raise exception 'There is no pending update for this game.' using errcode = '22023';
  end if;

  update public.games
     set game_code     = coalesce(nullif(v_pending.code, ''), game_code),
         title         = coalesce(nullif(trim(v_pending.title), ''), title),
         description   = coalesce(v_pending.description, description),
         hashtags      = coalesce(v_pending.hashtags, hashtags),
         template_slug = coalesce(v_pending.template_slug, template_slug),
         version       = greatest(version + 1, coalesce(v_pending.version, 0))
   where id = p_game_id;

  delete from public.game_pending_updates where game_id = p_game_id;
end;
$$;

-- ----------------------------------------------------------------------------
-- library_apply_draft_update: drafts only. Copies the pending update into the
-- game but keeps it unpublished.
-- ----------------------------------------------------------------------------
create or replace function public.library_apply_draft_update(p_game_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_game public.games%rowtype;
  v_pending public.game_pending_updates%rowtype;
begin
  if auth.uid() is null or not public.is_developer() then
    raise exception 'Developer access required.' using errcode = '42501';
  end if;

  select * into v_game
    from public.games
   where id = p_game_id
     and creator_id = auth.uid()
     and status <> 'banned'
   for update;

  if not found then
    raise exception 'Game not found or locked.' using errcode = '42501';
  end if;

  if v_game.status <> 'draft' then
    raise exception 'Only draft games can apply an update without publishing.'
      using errcode = '22023';
  end if;

  select * into v_pending
    from public.game_pending_updates
   where game_id = p_game_id
   for update;

  if not found then
    raise exception 'There is no pending update for this game.' using errcode = '22023';
  end if;

  update public.games
     set game_code     = coalesce(nullif(v_pending.code, ''), game_code),
         title         = coalesce(nullif(trim(v_pending.title), ''), title),
         description   = coalesce(v_pending.description, description),
         hashtags      = coalesce(v_pending.hashtags, hashtags),
         template_slug = coalesce(v_pending.template_slug, template_slug),
         version       = greatest(version + 1, coalesce(v_pending.version, 0))
   where id = p_game_id;

  delete from public.game_pending_updates where game_id = p_game_id;
end;
$$;

-- ----------------------------------------------------------------------------
-- library_discard_update: throw the pending update away. Nothing live changes.
-- ----------------------------------------------------------------------------
create or replace function public.library_discard_update(p_game_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or not public.is_developer() then
    raise exception 'Developer access required.' using errcode = '42501';
  end if;

  if not exists (
    select 1 from public.games
     where id = p_game_id
       and creator_id = auth.uid()
       and status <> 'banned'
  ) then
    raise exception 'Game not found or locked.' using errcode = '42501';
  end if;

  delete from public.game_pending_updates where game_id = p_game_id;

  if not found then
    raise exception 'There is no pending update for this game.' using errcode = '22023';
  end if;
end;
$$;

revoke all on function public.library_publish_update(uuid) from public;
revoke all on function public.library_apply_draft_update(uuid) from public;
revoke all on function public.library_discard_update(uuid) from public;

grant execute on function public.library_publish_update(uuid) to authenticated;
grant execute on function public.library_apply_draft_update(uuid) to authenticated;
grant execute on function public.library_discard_update(uuid) to authenticated;
