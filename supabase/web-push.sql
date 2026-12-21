-- ============================================================================
-- ForgeVyn web push notifications
-- Run ONCE in the Supabase SQL Editor (safe to run again).
--
--   * push_subscriptions (owner-only RLS) stores each device subscription
--   * message_accepted notification when a message request is accepted
--
-- Delivery is handled by /api/push/send, which is called by a Supabase
-- Database Webhook on notifications INSERT (configure it in the dashboard:
-- table public.notifications, event INSERT, URL https://forgevyn.com/api/push/send,
-- header x-push-secret: <PUSH_DISPATCH_SECRET>).
-- ============================================================================


-- 1. SUBSCRIPTIONS -----------------------------------------------------------
create table if not exists public.push_subscriptions (
  user_id    uuid not null references auth.users (id) on delete cascade,
  endpoint   text not null,
  p256dh     text not null,
  auth       text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, endpoint)
);

create index if not exists push_subscriptions_endpoint_idx
  on public.push_subscriptions (endpoint);

alter table public.push_subscriptions enable row level security;

revoke all on public.push_subscriptions from anon, authenticated;
grant select, insert, update, delete on public.push_subscriptions to authenticated;

drop policy if exists "push_subscriptions_read_own" on public.push_subscriptions;
create policy "push_subscriptions_read_own"
  on public.push_subscriptions for select
  to authenticated
  using (user_id = auth.uid());

drop policy if exists "push_subscriptions_insert_own" on public.push_subscriptions;
create policy "push_subscriptions_insert_own"
  on public.push_subscriptions for insert
  to authenticated
  with check (user_id = auth.uid());

drop policy if exists "push_subscriptions_update_own" on public.push_subscriptions;
create policy "push_subscriptions_update_own"
  on public.push_subscriptions for update
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists "push_subscriptions_delete_own" on public.push_subscriptions;
create policy "push_subscriptions_delete_own"
  on public.push_subscriptions for delete
  to authenticated
  using (user_id = auth.uid());


-- 2. ACCEPTED-CHAT NOTIFICATION ----------------------------------------------
-- Fires once when a pending request becomes accepted, so the requester gets
-- an in-app notification (and therefore a push through the webhook).
create or replace function public.notify_message_request_accepted()
returns trigger
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_requester uuid := old.requested_by;
begin
  if new.status <> 'accepted' or old.status <> 'pending' then
    return new;
  end if;

  if v_requester is null then
    return new;
  end if;

  perform public.insert_notification(
    p_user_id := v_requester,
    p_type    := 'message_accepted',
    p_title   := 'Message request accepted',
    p_body    := 'Your message request was accepted. Open the chat to say hi.',
    p_data    := jsonb_build_object('conversationId', new.id)
  );

  return new;
end;
$$;

drop trigger if exists notify_message_request_accepted on public.conversations;
create trigger notify_message_request_accepted
  after update on public.conversations
  for each row
  execute function public.notify_message_request_accepted();
