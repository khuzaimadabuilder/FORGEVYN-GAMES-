-- ============================================================================
-- ForgeVyn sign-in lockout (per account)
-- Run ONCE in the Supabase SQL Editor (safe to run again).
--
-- login_attempts is written only by the server route /api/auth/sign-in with
-- the service role. Emails are hashed (SHA-256) before they ever reach the
-- database and passwords are never stored.
-- ============================================================================

create table if not exists public.login_attempts (
  id         uuid primary key default gen_random_uuid(),
  email_hash text not null,
  ip         text,
  succeeded  boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists login_attempts_email_created_idx
  on public.login_attempts (email_hash, created_at desc);

create index if not exists login_attempts_created_idx
  on public.login_attempts (created_at);

alter table public.login_attempts enable row level security;

-- No client policies: only the service role (server routes) may read or write.
revoke all on public.login_attempts from anon, authenticated;
grant all on public.login_attempts to service_role;

/** Remove attempts older than the lockout window (safe to call any time). */
create or replace function public.cleanup_login_attempts(
  p_older_than interval default interval '7 days'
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
  delete from public.login_attempts
   where created_at < now() - p_older_than;
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke all on function public.cleanup_login_attempts(interval) from public;
grant execute on function public.cleanup_login_attempts(interval) to service_role;
