import { createClient } from "@supabase/supabase-js";

/**
 * GET /api/account/sessions
 *
 * Verifies the caller's bearer token, then returns ONLY that user's active
 * auth sessions with safe fields. The installed Supabase admin SDK has no
 * session-listing API, so sessions are read through the security-definer
 * my_active_sessions() RPC (auth.sessions is never exposed to the browser).
 * The service key is never used or sent here.
 */

type SessionRow = {
  id: string;
  created_at: string | null;
  updated_at: string | null;
  user_agent: string | null;
  ip: string | null;
  is_current: boolean;
};

export async function GET(request: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  if (!url || !key) {
    return Response.json(
      { error: "Accounts are not configured on the server." },
      { status: 500 },
    );
  }

  const authorization = request.headers.get("authorization") ?? "";
  const token = authorization.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length).trim()
    : "";

  if (!token) {
    return Response.json(
      { error: "Sign in again to see your active sessions." },
      { status: 401 },
    );
  }

  const supabase = createClient(url, key, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser(token);

  if (userError || !user) {
    return Response.json(
      { error: "Your session expired. Sign in again." },
      { status: 401 },
    );
  }

  const { data, error } = await supabase.rpc("my_active_sessions");

  if (error) {
    if (
      error.code === "42883" ||
      error.code === "PGRST202" ||
      error.code === "42P01"
    ) {
      return Response.json(
        {
          error:
            "Active sessions aren't set up yet. Ask the admin to run supabase/read-receipts-sessions.sql.",
        },
        { status: 500 },
      );
    }

    return Response.json(
      { error: "Could not load your active sessions right now." },
      { status: 500 },
    );
  }

  const sessions = ((data ?? []) as SessionRow[]).map((row) => ({
    id: row.id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    userAgent: row.user_agent,
    ip: row.ip,
    isCurrent: Boolean(row.is_current),
  }));

  return Response.json(
    { sessions },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
