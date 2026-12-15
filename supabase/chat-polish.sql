-- ============================================================================
-- Chat polish: delete your own messages + one-message request limit
-- Run ONCE in the Supabase SQL Editor (safe to run again).
-- ============================================================================

-- Senders can delete their own messages.
drop policy if exists "messages_sender_delete" on public.messages;
create policy "messages_sender_delete"
  on public.messages for delete
  to authenticated
  using (sender_id = auth.uid());

grant delete on public.messages to authenticated;

-- A pending request allows exactly one message from the requester.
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
         or (
           c.status = 'pending'
           and c.requested_by = p_user_id
           and (
             select count(*)
               from public.messages m
              where m.conversation_id = c.id
                and m.sender_id = p_user_id
           ) < 1
         )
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
