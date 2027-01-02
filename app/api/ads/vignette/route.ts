import { createClient } from "@supabase/supabase-js";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { MONETAG_VIGNETTE_ORIGIN, MONETAG_VIGNETTE_ZONE_ID } from "@/lib/ads/config";
import { resolveEligibleGroupGames } from "@/lib/ads/eligibility";
import { signVignetteSession, verifyVignetteSession } from "@/lib/ads/session";

/**
 * POST /api/ads/vignette
 *
 * Server-authoritative Vignette feed-card session + unverified impression.
 *  - mode="init": mints an HMAC-signed session token bound to the viewer and
 *    server-verified eligible game IDs. NO points, NO DB writes.
 *  - mode="impression": records an *unverified* ad_point_events row
 *    (is_verified=false) via record_ad_point_event() with idempotency key.
 *    Unverified rows never count toward 5,000/10,000 eligibility or payouts.
 *
 * Verified feed-card points (1 pt) are only written by
 * POST /api/ads/postback from Monetag's S2S postback with a shared secret.
 * Rendering the script alone can NEVER mint verified points.
 */

type Body = {
  mode?: unknown;
  groupGameIds?: unknown;
  sessionToken?: unknown;
};

async function getViewer(request: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  if (!url || !key) return null;

  const token = (request.headers.get("authorization") ?? "")
    .replace(/^Bearer\s+/i, "")
    .trim();
  if (!token) return null;

  const supabase = createClient(url, key, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

  const {
    data: { user },
    error,
  } = await supabase.auth.getUser(token);
  return error || !user ? null : user;
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as Body | null;
  const mode = body?.mode === "impression" ? "impression" : "init";

  const viewer = await getViewer(request);
  const admin = getAdminSupabase();
  const eligibleIds = await resolveEligibleGroupGames(
    admin,
    body?.groupGameIds,
    viewer?.id ?? null,
  );

  if (eligibleIds.length === 0) {
    return Response.json(
      { error: "No eligible published games in this 6-game batch." },
      { status: 400 },
    );
  }

  if (mode === "init") {
    const now = Math.floor(Date.now() / 1000);
    const sessionToken = await signVignetteSession({
      sid: crypto.randomUUID(),
      uid: viewer?.id ?? null,
      gids: eligibleIds,
      iat: now,
      exp: now + 1800,
    });

    if (!sessionToken) {
      return Response.json(
        { error: "Vignette sessions are not configured on the server." },
        { status: 503 },
      );
    }

    return Response.json({
      ok: true,
      sessionToken,
      zoneId: MONETAG_VIGNETTE_ZONE_ID,
      scriptUrl: `${MONETAG_VIGNETTE_ORIGIN}/vignette.min.js`,
    });
  }

  // mode === "impression": unverified server record only.
  const token = typeof body?.sessionToken === "string" ? body.sessionToken : "";
  const session = await verifyVignetteSession(token);

  if (!session || (viewer && session.uid !== viewer.id)) {
    return Response.json({ error: "Invalid or expired ad session." }, { status: 400 });
  }

  if (!viewer) {
    return Response.json({ ok: true, recordedImpression: false });
  }

  const serverEligible = await resolveEligibleGroupGames(
    admin,
    session.gids,
    viewer.id,
  );
  if (serverEligible.length === 0) {
    return Response.json({ error: "Ad batch is no longer eligible." }, { status: 400 });
  }

  const country = (request.headers.get("cf-ipcountry") ?? "").trim().toUpperCase();
  const ip = (request.headers.get("cf-connecting-ip") ?? "").trim();
  const hash = async (value: string) =>
    Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))),
    )
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");

  const { error: recordError } = await admin.rpc("record_ad_point_event", {
    p_idempotency_key: `fv-vignette-imp:${session.sid}`,
    p_event_type: "feed_card_6scroll",
    p_viewer_id: viewer.id,
    p_group_game_ids: serverEligible,
    p_country_code: /^[A-Z]{2}$/.test(country) ? country : null,
    p_session_id_hash: await hash(`vignette:${session.sid}:${viewer.id}`),
    p_viewer_ip_hash: ip ? await hash(`ip:${ip}:${viewer.id}`) : "",
    p_verification_source: "server_session",
    p_is_verified: false,
    p_metadata: { zoneId: session.zoneId, stage: "impression_unverified" },
  });

  return Response.json({
    ok: !recordError,
    recordedImpression: !recordError,
    warning: recordError?.message ?? null,
  });
}
