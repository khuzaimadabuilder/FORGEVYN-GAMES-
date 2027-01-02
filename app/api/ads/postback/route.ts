import { getAdminSupabase } from "@/lib/supabase/admin";
import { resolveEligibleGroupGames } from "@/lib/ads/eligibility";
import { verifyVignetteSession } from "@/lib/ads/session";

/**
 * POST /api/ads/postback
 *
 * Server-to-server confirmation for Monetag Vignette feed cards.
 * Requires x-monetag-secret matching MONETAG_POSTBACK_SECRET (a Cloudflare
 * Worker secret). This is the ONLY path that writes is_verified = true for
 * feed_card_6scroll (1 pt), so rendering a script or posting from a browser
 * can never mint verified points.
 *
 * Expected body (adapt field names to Monetag's postback template):
 *   { session_id | ymid, transaction_id | tx_id,
 *     reward_event_type, estimated_price? }
 */

type Body = Record<string, unknown>;

function str(value: unknown, max = 200): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

export async function POST(request: Request) {
  const expectedSecret = process.env.MONETAG_POSTBACK_SECRET;
  const providedSecret = request.headers.get("x-monetag-secret") ?? "";

  if (!expectedSecret) {
    return Response.json(
      { error: "Monetag postback verification is not configured." },
      { status: 503 },
    );
  }
  if (providedSecret.length !== expectedSecret.length || providedSecret !== expectedSecret) {
    return Response.json({ error: "Unauthorized postback." }, { status: 401 });
  }

  const body = (await request.json().catch(() => null)) as Body | null;
  if (!body) return Response.json({ error: "Invalid postback." }, { status: 400 });

  const sessionToken = str(body.session_id) || str(body.ymid);
  const txId = str(body.transaction_id) || str(body.tx_id);
  const rewardType = str(body.reward_event_type, 40).toLowerCase();
  const estimatedPrice = Number(body.estimated_price ?? 0);

  if (!sessionToken || !txId) {
    return Response.json({ error: "Missing session or transaction id." }, { status: 400 });
  }

  const session = await verifyVignetteSession(sessionToken);
  if (!session || !session.uid) {
    return Response.json({ error: "Invalid or expired ad session." }, { status: 400 });
  }

  // Accept only genuine completion/value events, not mere impressions.
  if (!["valued", "completed", "reward"].includes(rewardType)) {
    return Response.json({ ok: true, recorded: false, reason: "non_verifying_event" });
  }

  const admin = getAdminSupabase();
  const eligibleIds = await resolveEligibleGroupGames(admin, session.gids, session.uid);
  if (eligibleIds.length === 0) {
    return Response.json({ recorded: false, reason: "no_eligible_games" });
  }

  const country = (request.headers.get("cf-ipcountry") ?? "").trim().toUpperCase();
  const ip = (request.headers.get("cf-connecting-ip") ?? "").trim();
  const hash = async (value: string) =>
    Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))),
    )
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");

  const { error } = await admin.rpc("record_ad_point_event", {
    p_idempotency_key: `fv-vignette-ver:${session.sid}`,
    p_provider_tx_id: `monetag:${txId}`,
    p_event_type: "feed_card_6scroll",
    p_viewer_id: session.uid,
    p_group_game_ids: eligibleIds,
    p_country_code: /^[A-Z]{2}$/.test(country) ? country : null,
    p_session_id_hash: await hash(`vignette:${session.sid}:${session.uid}`),
    p_viewer_ip_hash: ip ? await hash(`ip:${ip}:${session.uid}`) : "",
    p_verification_source: "s2s_postback",
    p_is_verified: true,
    p_metadata: {
      zoneId: session.zoneId,
      rewardEventType: rewardType,
      estimatedPrice: Number.isFinite(estimatedPrice) ? estimatedPrice : 0,
    },
  });

  if (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }

  return Response.json({ ok: true, recorded: true, points: 1 });
}
