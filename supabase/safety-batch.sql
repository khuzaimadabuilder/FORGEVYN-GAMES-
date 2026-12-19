-- ============================================================================
-- ForgeVyn safety batch — server-enforced rate limits, user/message reports,
-- moderation queues and message-request spam protection.
-- Run ONCE in the Supabase SQL Editor (safe to run again).
-- ============================================================================


-- 1. RATE LIMITS -------------------------------------------------------------
create table if not exists public.rate_limits (
  id                 uuid primary key default gen_random_uuid(),
  user_id            uuid not null references auth.users (id) on delete cascade,
  action             text not null,
  window_start       timestamptz not null,
  short_window_start timestamptz not null,
  created_at         timestamptz not null default now()
);

create index if not exists rate_limits_user_action_window_idx
  on public.rate_limits (user_id, action, window_start desc);

create index if not exists rate_limits_cleanup_idx
  on public.rate_limits (created_at);

alter table public.rate_limits enable row level security;
revoke all on public.rate_limits from anon, authenticated;

/**
 * Count a user's actions in fixed short + daily windows and raise a friendly
 * error when either limit is exceeded. Called only from security-definer code.
 */
create or replace function public.check_rate_limit(p_action text)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_user         uuid := auth.uid();
  v_now          timestamptz := now();
  v_day          timestamptz;
  v_short        timestamptz;
  v_short_limit  integer;
  v_day_limit    integer;
  v_short_count  integer;
  v_day_count    integer;
  v_created      timestamptz;
begin
  if v_user is null then
    raise exception 'Sign in to continue.' using errcode = '42501';
  end if;

  v_day := date_trunc('day', v_now);

  case p_action
    when 'click' then
      v_short := date_trunc('hour', v_now) +
        (floor(extract(minute from v_now) / 10) * 10 || ' minutes')::interval;
      v_short_limit := 30;
      v_day_limit := 200;
    when 'message' then
      v_short := date_trunc('minute', v_now);
      v_short_limit := 30;
      v_day_limit := 500;
    when 'message_request' then
      v_short := date_trunc('hour', v_now);
      v_short_limit := 5;
      v_day_limit := 20;
    when 'report' then
      v_short := date_trunc('hour', v_now);
      v_short_limit := 5;
      v_day_limit := 20;
    else
      raise exception 'Unknown rate-limited action.' using errcode = '22023';
  end case;

  select created_at into v_created from public.profiles where id = v_user;
  if v_created is not null and v_created > v_now - interval '24 hours' then
    v_day_limit := greatest(1, floor(v_day_limit / 2));
  end if;

  select count(*) into v_day_count
    from public.rate_limits
   where user_id = v_user
     and action = p_action
     and window_start = v_day;

  select count(*) into v_short_count
    from public.rate_limits
   where user_id = v_user
     and action = p_action
     and window_start = v_day
     and short_window_start = v_short;

  if v_short_count >= v_short_limit or v_day_count >= v_day_limit then
    raise exception 'You''re doing that too fast. Try again in a few minutes.' using errcode = 'P0001';
  end if;

  insert into public.rate_limits (user_id, action, window_start, short_window_start)
  values (v_user, p_action, v_day, v_short);
end;
$$;

revoke all on function public.check_rate_limit(text) from public;
grant execute on function public.check_rate_limit(text) to authenticated;

/** Remove old rate-limit rows (call from the SQL editor or a scheduled job). */
create or replace function public.cleanup_rate_limits(
  p_older_than interval default interval '2 days'
)
returns integer
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_deleted integer;
begin
  delete from public.rate_limits
   where created_at < now() - p_older_than;
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke all on function public.cleanup_rate_limits(interval) from public;
grant execute on function public.cleanup_rate_limits(interval) to service_role;


-- 2. USER + MESSAGE REPORTS --------------------------------------------------
create table if not exists public.user_reports (
  id              uuid primary key default gen_random_uuid(),
  reporter_id     uuid not null references public.profiles (id) on delete cascade,
  reported_user_id uuid not null references public.profiles (id) on delete cascade,
  reason          text not null
                  check (reason in ('harassment','spam','hate','impersonation','inappropriate','other')),
  details         text not null default ''
                  check (char_length(details) <= 2000),
  status          text not null default 'open'
                  check (status in ('open','reviewing','resolved','dismissed')),
  created_at      timestamptz not null default now(),
  reviewed_at     timestamptz,
  reviewed_by     uuid references public.profiles (id) on delete set null,
  constraint user_reports_no_self check (reporter_id <> reported_user_id)
);

create table if not exists public.message_reports (
  id               uuid primary key default gen_random_uuid(),
  reporter_id      uuid not null references public.profiles (id) on delete cascade,
  message_id       uuid not null references public.messages (id) on delete cascade,
  conversation_id  uuid not null references public.conversations (id) on delete cascade,
  reported_user_id uuid not null references public.profiles (id) on delete cascade,
  reported_text    text not null default ''
                   check (char_length(reported_text) <= 2000),
  reason           text not null
                   check (reason in ('harassment','spam','hate','impersonation','inappropriate','other')),
  details          text not null default ''
                   check (char_length(details) <= 2000),
  status           text not null default 'open'
                   check (status in ('open','reviewing','resolved','dismissed')),
  created_at       timestamptz not null default now(),
  reviewed_at      timestamptz,
  reviewed_by      uuid references public.profiles (id) on delete set null,
  constraint message_reports_no_self check (reporter_id <> reported_user_id)
);

create index if not exists user_reports_status_idx
  on public.user_reports (status, created_at desc);
create index if not exists user_reports_target_idx
  on public.user_reports (reported_user_id, created_at desc);
create index if not exists message_reports_status_idx
  on public.message_reports (status, created_at desc);
create index if not exists message_reports_message_idx
  on public.message_reports (message_id);

-- One open report per reporter + target.
create unique index if not exists user_reports_one_open_idx
  on public.user_reports (reporter_id, reported_user_id)
  where status in ('open', 'reviewing');

create unique index if not exists message_reports_one_open_idx
  on public.message_reports (reporter_id, message_id)
  where status in ('open', 'reviewing');

alter table public.user_reports enable row level security;
alter table public.message_reports enable row level security;

revoke all on public.user_reports from anon, authenticated;
revoke all on public.message_reports from anon, authenticated;
grant select, insert on public.user_reports to authenticated;
grant select, insert, update on public.user_reports to authenticated;
grant select, insert on public.message_reports to authenticated;
grant select, insert, update on public.message_reports to authenticated;

-- Reporters see and insert only their own reports; moderators see and act on all.
drop policy if exists "user_reports_insert_own" on public.user_reports;
create policy "user_reports_insert_own"
  on public.user_reports for insert to authenticated
  with check (reporter_id = auth.uid() and status = 'open');

drop policy if exists "user_reports_read_own" on public.user_reports;
create policy "user_reports_read_own"
  on public.user_reports for select to authenticated
  using (reporter_id = auth.uid() or public.is_moderator());

drop policy if exists "user_reports_update_moderator" on public.user_reports;
create policy "user_reports_update_moderator"
  on public.user_reports for update to authenticated
  using (public.is_moderator())
  with check (public.is_moderator());

drop policy if exists "message_reports_insert_own" on public.message_reports;
create policy "message_reports_insert_own"
  on public.message_reports for insert to authenticated
  with check (reporter_id = auth.uid() and status = 'open');

drop policy if exists "message_reports_read_own" on public.message_reports;
create policy "message_reports_read_own"
  on public.message_reports for select to authenticated
  using (reporter_id = auth.uid() or public.is_moderator());

drop policy if exists "message_reports_update_moderator" on public.message_reports;
create policy "message_reports_update_moderator"
  on public.message_reports for update to authenticated
  using (public.is_moderator())
  with check (public.is_moderator());


-- 3. REPORT + MESSAGE RATE LIMIT TRIGGERS ------------------------------------
create or replace function public.rate_limit_report_insert()
returns trigger
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
begin
  if new.reporter_id is distinct from auth.uid() then
    raise exception 'You can only report as yourself.' using errcode = '42501';
  end if;

  perform public.check_rate_limit('report');
  return new;
end;
$$;

drop trigger if exists rate_limit_game_reports on public.game_reports;
create trigger rate_limit_game_reports
  before insert on public.game_reports
  for each row execute function public.rate_limit_report_insert();

drop trigger if exists rate_limit_user_reports on public.user_reports;
create trigger rate_limit_user_reports
  before insert on public.user_reports
  for each row execute function public.rate_limit_report_insert();

drop trigger if exists rate_limit_message_reports on public.message_reports;
create trigger rate_limit_message_reports
  before insert on public.message_reports
  for each row execute function public.rate_limit_report_insert();

create or replace function public.rate_limit_message_insert()
returns trigger
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
begin
  if new.sender_id is distinct from auth.uid() then
    raise exception 'You can only send your own messages.' using errcode = '42501';
  end if;

  perform public.check_rate_limit('message');
  return new;
end;
$$;

drop trigger if exists rate_limit_messages on public.messages;
create trigger rate_limit_messages
  before insert on public.messages
  for each row execute function public.rate_limit_message_insert();


-- 4. CLICK RATE LIMIT --------------------------------------------------------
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
    perform public.check_rate_limit('click');

    insert into public.user_clicks (follower_id, target_id)
    values (v_user_id, p_target_id);
    v_clicked := true;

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


-- 5. MESSAGE REQUEST SPAM PROTECTION -----------------------------------------
alter table public.conversations
  add column if not exists request_text_hash text,
  add column if not exists request_text_at timestamptz;

create or replace function public.create_conversation_with(p_target_id uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id         uuid := auth.uid();
  v_mutual          boolean := false;
  v_private         boolean := false;
  v_requests        boolean := false;
  v_requires_request boolean;
  v_created         timestamptz;
  v_request_count   integer := 0;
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

  select is_private, message_requests_enabled
    into v_private, v_requests
    from public.profiles
   where id = p_target_id;

  select exists (
    select 1
      from public.user_clicks a
      join public.user_clicks b
        on a.follower_id = v_user_id
       and a.target_id = p_target_id
       and b.follower_id = p_target_id
       and b.target_id = v_user_id
  ) into v_mutual;

  v_requires_request :=
    not coalesce(v_mutual, false)
    and (coalesce(v_private, false) or coalesce(v_requests, false));

  if v_requires_request then
    perform public.check_rate_limit('message_request');

    select created_at into v_created from public.profiles where id = v_user_id;

    select count(*) into v_request_count
      from public.conversations
     where requested_by = v_user_id
       and requested_at >= now() - interval '24 hours';

    -- Brand-new accounts get a tighter first-day request allowance.
    if v_created is not null and v_created > now() - interval '24 hours' and v_request_count >= 3 then
      raise exception 'This request looks like spam. Try a personal message or wait for them to accept.' using errcode = 'P0001';
    end if;
  end if;

  return public.ensure_conversation_ex(
    v_user_id,
    p_target_id,
    v_requires_request,
    case when v_requires_request then v_user_id else null end
  );
end;
$$;

revoke all on function public.create_conversation_with(uuid) from public;
grant execute on function public.create_conversation_with(uuid) to authenticated;

/**
 * Send the single first message of a pending request. The client sends only a
 * normalized SHA-256 hash of the plaintext — the message body stays encrypted.
 */
create or replace function public.send_request_message(
  p_conversation_id uuid,
  p_ciphertext text,
  p_iv text,
  p_text_hash text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_user        uuid := auth.uid();
  v_target      uuid;
  v_hash        text := nullif(left(coalesce(p_text_hash, ''), 64), '');
  v_same_sender integer := 0;
  v_same_target integer := 0;
  v_message_id  uuid;
begin
  if v_user is null then
    raise exception 'Sign in to send a message request.' using errcode = '42501';
  end if;

  if p_conversation_id is null or nullif(p_ciphertext, '') is null or nullif(p_iv, '') is null then
    raise exception 'Invalid message request.' using errcode = '22023';
  end if;

  if not public.can_message_in_conversation(p_conversation_id, v_user) then
    raise exception 'You can no longer message in this chat.' using errcode = '42501';
  end if;

  select cp.user_id into v_target
    from public.conversation_participants cp
   where cp.conversation_id = p_conversation_id
     and cp.user_id <> v_user
   limit 1;

  if v_hash is not null then
    select count(distinct c.id) into v_same_sender
      from public.conversations c
     where c.requested_by = v_user
       and c.request_text_hash = v_hash
       and c.request_text_at >= now() - interval '24 hours';

    if v_same_sender >= 5 then
      raise exception 'This request looks like spam. Try a personal message or wait for them to accept.' using errcode = 'P0001';
    end if;

    select count(*) into v_same_target
      from public.conversations c
      join public.conversation_participants cp
        on cp.conversation_id = c.id and cp.user_id = v_target
     where c.status = 'pending'
       and c.requested_by = v_user
       and c.request_text_hash = v_hash
       and c.id <> p_conversation_id;

    if v_same_target >= 3 then
      raise exception 'This request looks like spam. Try a personal message or wait for them to accept.' using errcode = 'P0001';
    end if;
  end if;

  -- The messages insert trigger enforces the per-minute/per-day message limit.
  insert into public.messages (conversation_id, sender_id, ciphertext, iv)
  values (p_conversation_id, v_user, p_ciphertext, p_iv)
  returning id into v_message_id;

  update public.conversations
     set request_text_hash = v_hash,
         request_text_at = now()
   where id = p_conversation_id;

  return v_message_id;
end;
$$;

revoke all on function public.send_request_message(uuid, text, text, text) from public;
grant execute on function public.send_request_message(uuid, text, text, text) to authenticated;
