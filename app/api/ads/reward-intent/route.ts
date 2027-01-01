import { createClient } from "@supabase/supabase-js";
import { getAdminSupabase } from "@/lib/supabase/admin";

/**
 * POST /api/ads/reward-intent
 *
 * Server-side intent/receipt for an in-game rewarded or revive ad.
 * Strict anti-spoofing boundary:
 *  - The client may only send { gameId, kind, requestId } (a host-generated
 *    nonce from the game's REQUEST_AD postMessage). It can NEVER submit point
 *    totals, dollar amounts, creator ids, CPMs, or country rates.
 *  - Nothing here writes ad_events, ad_revenue_ledger, or profiles.balance.
 *    The old playtime-weighted settlement is paused pending the owner-approved
 *    ad-point pool design.
 *  - Returns an HMAC-signed, short-lived receipt that the host may use to grant
 *    the in-game reward.
 *  - Records one server-verified `reward_ad` event (6 points, is_verified=true)
 *    via record_ad_point_event() after verifying session, game eligibility,
 *    nonce, rate limits and non-self-play. Future provider S2S postbacks can
 *    additionally record `feed_card_6scroll` / `reward_ad` events with
 *    verification_source='s2s_postback' and is_verified=true.
 */

type Body = {
  gameId?: unknown;
  kind?: unknown;
  requestId?: unknown;
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type RateEntry = {
  times: number[];
};

// Best-effort per-isolate replay protection. Durable, cross-instance rate
// limits and point accounting must be enforced by the future Antigravity RPC.
const requestNonces = new Map<string, number>();
const userGameHits = new Map<string, RateEntry>();
const REQUEST_TTL_MS = 60 * 60 * 1000;
const MAX_HITS_PER_HOUR = 12;
const MIN_GAP_MS = 10_000;

function pruneMaps(now: number) {
  for (const [key, expires] of requestNonces) {
    if (expires <= now) requestNonces.delete(key);
  }
  for (const [key, entry] of userGameHits) {
    entry.times = entry.times.filter((time) => now - time < REQUEST_TTL_MS);
    if (entry.times.length === 0) userGameHits.delete(key);
  }
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function signReceipt(payload: Record<string, unknown>, secret: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const body = base64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const signature = base64Url(
    new Uint8Array(
      await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)),
    ),
  );
  return `${body}.${signature}`;
}

export async function POST(request: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const signingSecret =
    process.env.SUPABASE_SECRET_KEY ?? process.env.PUSH_DISPATCH_SECRET;

  if (!url || !key || !signingSecret) {
    return Response.json(
      { error: "Reward intents are not configured on the server." },
      { status: 503 },
    );
  }

  const authorization = request.headers.get("authorization") ?? "";
  const token = authorization.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length).trim()
    : "";

  if (!token) {
    return Response.json(
      { error: "Sign in to receive an ad reward." },
      { status: 401 },
    );
  }

  const body = (await request.json().catch(() => null)) as Body | null;
  const gameId = typeof body?.gameId === "string" ? body.gameId : "";
  const kind = body?.kind === "revive" || body?.kind === "reward" ? body.kind : "";
  const requestId = typeof body?.requestId === "string" ? body.requestId : "";

  if (!UUID_RE.test(gameId) || !kind || !UUID_RE.test(requestId)) {
    return Response.json({ error: "Invalid ad request." }, { status: 400 });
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
    return Response.json(
      { error: "Your session expired. Sign in again." },
      { status: 401 },
    );
  }

  // Only published, non-banned games can produce a verifiable intent.
  const { data: game, error: gameError } = await supabase
    .from("games")
    .select("id, status, is_banned, creator_id")
    .eq("id", gameId)
    .maybeSingle();

  if (gameError) {
    return Response.json({ error: "Could not verify that game." }, { status: 500 });
  }
  if (!game || game.status !== "published" || game.is_banned) {
    return Response.json({ error: "This game is not eligible for rewards." }, { status: 403 });
  }
  if (game.creator_id === user.id) {
    return Response.json({ error: "Self-play does not count toward rewards." }, { status: 403 });
  }

  const now = Date.now();
  pruneMaps(now);

  if (requestNonces.has(requestId)) {
    return Response.json({ error: "This ad request was already used." }, { status: 409 });
  }

  const rateKey = `${user.id}:${gameId}`;
  const entry = userGameHits.get(rateKey) ?? { times: [] };
  if (entry.times.length >= MAX_HITS_PER_HOUR) {
    return Response.json(
      { error: "Reward limit reached for this game. Try again later." },
      { status: 429 },
    );
  }
  const last = entry.times[entry.times.length - 1] ?? 0;
  if (now - last < MIN_GAP_MS) {
    return Response.json(
      { error: "Please wait a moment before requesting another reward." },
      { status: 429 },
    );
  }

  entry.times.push(now);
  userGameHits.set(rateKey, entry);
  requestNonces.set(requestId, now + REQUEST_TTL_MS);

  const receiptId = crypto.randomUUID();
  const receipt = await signReceipt(
    {
      rid: receiptId,
      uid: user.id,
      gid: gameId,
      kind,
      nonce: requestId,
      iat: Math.floor(now / 1000),
      exp: Math.floor(now / 1000) + 600,
      rv: "ad-points-v1",
    },
    signingSecret,
  );

  // Server-verified ingestion: only this server can call record_ad_point_event
  // (requires service_role), and it marks is_verified = true. Client never
  // supplies points, amounts, country or creator ids.
  try {
    const country = (request.headers.get("cf-ipcountry") ?? "").trim().toUpperCase();
    const ip = (request.headers.get("cf-connecting-ip") ?? "").trim();
    const hash = async (value: string) =>
      Array.from(
        new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))),
      )
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");

    const { error: recordError } = await getAdminSupabase().rpc(
      "record_ad_point_event",
      {
        p_idempotency_key: `fv-reward:${requestId}`,
        p_event_type: "reward_ad",
        p_viewer_id: user.id,
        p_game_id: gameId,
        p_country_code: /^[A-Z]{2}$/.test(country) ? country : null,
        p_session_id_hash: await hash(`session:${requestId}:${user.id}`),
        p_viewer_ip_hash: ip ? await hash(`ip:${ip}:${user.id}`) : "",
        p_verification_source: "server_session",
        p_is_verified: true,
        p_metadata: { receiptId, kind },
      },
    );

    if (recordError) {
      console.warn("[ads/reward-intent] verified point recording failed", {
        message: recordError.message,
      });
    }
  } catch (error) {
    console.warn("[ads/reward-intent] verified point recording unavailable", {
      message: error instanceof Error ? error.message : "unknown",
    });
  }

  return Response.json({
    ok: true,
    receipt,
    status: "verified",
  });
}
