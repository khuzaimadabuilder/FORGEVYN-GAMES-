-- ============================================================================
-- One like notification per player + game
-- Run ONCE in the Supabase SQL Editor (safe to run again).
-- ============================================================================

create or replace function public.notify_game_like()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_creator uuid;
  v_title text;
  v_username text;
begin
  select g.creator_id, g.title
    into v_creator, v_title
    from public.games g
   where g.id = new.game_id;

  if v_creator is null or v_creator = new.user_id then
    return null;
  end if;

  -- A player gets exactly one like notification per game, even if they
  -- unlike and like again many times. Current likes_count still reflects
  -- the real like state for ranking.
  if exists (
    select 1
      from public.notifications n
     where n.user_id = v_creator
       and n.type = 'game_like'
       and n.actor_id = new.user_id
       and n.data ->> 'gameId' = new.game_id::text
  ) then
    return null;
  end if;

  select username into v_username
    from public.profiles
   where id = new.user_id;

  perform public.insert_notification(
    v_creator,
    'game_like',
    'New like',
    coalesce('@' || v_username, 'Someone') || ' liked your game "' || v_title || '"',
    jsonb_build_object(
      'gameId', new.game_id,
      'actorId', new.user_id
    ),
    new.user_id
  );

  return null;
end;
$$;

-- Clean up existing duplicate like notifications (keep the earliest).
delete from public.notifications n
using public.notifications keep
 where n.type = 'game_like'
   and keep.type = 'game_like'
   and n.user_id = keep.user_id
   and n.actor_id is not distinct from keep.actor_id
   and n.data ->> 'gameId' = keep.data ->> 'gameId'
   and n.created_at > keep.created_at;
