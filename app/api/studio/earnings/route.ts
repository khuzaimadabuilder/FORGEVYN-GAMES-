import { createClient } from "@supabase/supabase-js";

/**
 * GET /api/studio/earnings
 *
 * Read-only earnings snapshot for a signed-in developer. Deliberately does NOT
 * call the legacy settle_ad_revenue() RPC: the old playtime-weighted formula is
 * paused while the owner reviews the ad-point pool design. Browser code can
 * never trigger balance crediting or ledger writes.
 */

export async function GET(request: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  if (!url || !key) {
    return Response.json(
      { error: "Supabase is not configured on the server." },
      { status: 500 },
    );
  }

  const authorization = request.headers.get("authorization") ?? "";
  const token = authorization.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length).trim()
    : "";

  if (!token) {
    return Response.json({ error: "Sign in to view earnings." }, { status: 401 });
  }

  const supabase = createClient(url, key, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser(token);

  if (userError || !user) {
    return Response.json({ error: "Your session expired. Sign in again." }, { status: 401 });
  }

  const [profileResult, statsResult, ledgerResult] = await Promise.all([
    supabase
      .from("profiles")
      .select("balance")
      .eq("id", user.id)
      .maybeSingle(),
    supabase
      .from("game_play_stats")
      .select("game_id, plays, active_play_seconds, games!game_play_stats_game_id_fkey(title)")
      .eq("creator_id", user.id)
      .order("active_play_seconds", { ascending: false }),
    supabase
      .from("ad_revenue_ledger")
      .select("id, kind, amount, formula, created_at")
      .eq("creator_id", user.id)
      .order("created_at", { ascending: false })
      .limit(50),
  ]);

  const error =
    profileResult.error ?? statsResult.error ?? ledgerResult.error;

  if (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }

  return Response.json({
    ok: true,
    balance: profileResult.data?.balance ?? 0,
    stats: statsResult.data ?? [],
    ledger: ledgerResult.data ?? [],
    settlementPaused: true,
    legacyFormula: false,
  });
}
