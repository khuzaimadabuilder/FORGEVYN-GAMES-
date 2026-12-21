-- ============================================================================
-- ForgeVyn new-message push notifications
-- Run ONCE in the Supabase SQL Editor (safe to run again).
--
--   * profiles.push_message_notifications (default on)
--   * pg_net trigger on public.messages INSERT → /api/push/send
--
-- Setup required once in Supabase:
--   select vault.create_secret('<PUSH_DISPATCH_SECRET>', 'push_dispatch_secret');
--   (pg_net must be enabled; the trigger silently does nothing without it.)
--
-- The trigger never sends message text: only ids and the sender's @username.
-- Pending message requests are skipped (they use the request notification).
-- ============================================================================


-- 1. PREFERENCE --------------------------------------------------------------
alter table public.profiles
  add column if not exists push_message_notifications boolean not null default true;


-- 2. NEW MESSAGE PUSH --------------------------------------------------------
create or replace function public.notify_new_message_push()
returns trigger
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_status      text;
  v_recipients  jsonb;
  v_sender_name text;
  v_secret      text;
begin
  -- Only real chats: pending requests already send a request notification.
  select c.status into v_status
    from public.conversations c
   where c.id = new.conversation_id;

  if v_status is distinct from 'accepted' then
    return new;
  end if;

  select coalesce(jsonb_agg(cp.user_id), '[]'::jsonb)
    into v_recipients
    from public.conversation_participants cp
   where cp.conversation_id = new.conversation_id
     and cp.user_id <> new.sender_id;

  if v_recipients is null or jsonb_array_length(v_recipients) = 0 then
    return new;
  end if;

  select username into v_sender_name
    from public.profiles
   where id = new.sender_id;

  -- The shared secret lives in Vault, never in this migration or the payload.
  begin
    select decrypted_secret into v_secret
      from vault.decrypted_secrets
     where name = 'push_dispatch_secret'
     limit 1;
  exception when others then
    v_secret := null;
  end;

  if v_secret is null then
    return new;
  end if;

  -- Fire-and-forget; a push problem must never break sending a message.
  begin
    perform net.http_post(
      url := 'https://forgevyn.com/api/push/send',
      body := jsonb_build_object(
        'kind', 'new_message',
        'conversationId', new.conversation_id,
        'senderId', new.sender_id,
        'recipientIds', v_recipients,
        'preview', '@' || coalesce(v_sender_name, 'player')
      ),
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-push-secret', v_secret
      ),
      timeout_milliseconds := 5000
    );
  exception when others then
    null;
  end;

  return new;
end;
$$;

drop trigger if exists notify_new_message_push on public.messages;
create trigger notify_new_message_push
  after insert on public.messages
  for each row
  execute function public.notify_new_message_push();
