import { createClient } from "@supabase/supabase-js";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { FORGEVYN_BUCKET } from "@/lib/mcp/spec";

/**
 * POST /api/studio/publish-update
 *
 * Publishes a game's pending AI update:
 *   1. Verify the caller's Supabase session, game ownership and banned state.
 *   2. Upload the pending bundle to the private `game-bundles` bucket.
 *   3. Call library_publish_update(), which copies the pending code live,
 *      bumps the version, reconciles storage and clears the pending row.
 *
 * If the RPC fails, the previous bundle is restored in Storage so the stored
 * copy never drifts from the live game.
 */

type PublishBody = {
  gameId?: unknown;
};

function setupMessage(error: { code?: string; message?: string }): string | null {
  if (
    error.code === "42P01" ||
    error.code === "42883" ||
    error.code === "PGRST202" ||
    error.code === "PGRST205"
  ) {
    return "Pending updates aren't set up yet. Run supabase/pending-updates.sql in the Supabase SQL editor.";
  }

  return null;
}

export async function POST(request: Request) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  if (!supabaseUrl || !supabaseKey) {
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
    return Response.json(
      { error: "Sign in again to publish an update." },
      { status: 401 },
    );
  }

  const body = (await request.json().catch(() => null)) as PublishBody | null;
  const gameId = typeof body?.gameId === "string" ? body.gameId.trim() : "";

  if (!gameId) {
    return Response.json({ error: "Choose a game first." }, { status: 400 });
  }

  const supabase = createClient(supabaseUrl, supabaseKey, {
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
      { error: "Your session expired. Sign in again and retry." },
      { status: 401 },
    );
  }

  const { data: game, error: gameError } = await supabase
    .from("games")
    .select("id, creator_id, status, bundle_path, game_code")
    .eq("id", gameId)
    .maybeSingle();

  if (gameError) {
    return Response.json(
      { error: "Could not load that game. Please try again." },
      { status: 500 },
    );
  }

  if (!game || game.creator_id !== user.id) {
    return Response.json({ error: "Game not found." }, { status: 404 });
  }

  if (game.status === "banned") {
    return Response.json(
      { error: "This game is banned and locked by moderation." },
      { status: 403 },
    );
  }

  const { data: pending, error: pendingError } = await supabase
    .from("game_pending_updates")
    .select("code, version")
    .eq("game_id", gameId)
    .maybeSingle();

  if (pendingError) {
    return Response.json(
      {
        error:
          setupMessage(pendingError) ??
          "Could not load the pending update. Please try again.",
      },
      { status: 500 },
    );
  }

  if (!pending || typeof pending.code !== "string" || !pending.code.trim()) {
    return Response.json(
      { error: "There is no pending update to publish." },
      { status: 409 },
    );
  }

  const admin = getAdminSupabase();
  const bundlePath = String(game.bundle_path ?? "") || `${user.id}/${gameId}/index.html`;

  const { error: uploadError } = await admin.storage
    .from(FORGEVYN_BUCKET)
    .upload(bundlePath, pending.code, {
      contentType: "text/html; charset=utf-8",
      upsert: true,
    });

  if (uploadError) {
    return Response.json(
      { error: `Could not upload the bundle: ${uploadError.message}` },
      { status: 500 },
    );
  }

  const { error: rpcError } = await supabase.rpc("library_publish_update", {
    p_game_id: gameId,
  });

  if (rpcError) {
    // Keep the stored bundle in sync with the live game.
    if (typeof game.game_code === "string" && game.game_code) {
      await admin.storage.from(FORGEVYN_BUCKET).upload(bundlePath, game.game_code, {
        contentType: "text/html; charset=utf-8",
        upsert: true,
      });
    }

    const quotaError = rpcError.code === "54000";

    return Response.json(
      {
        error: quotaError
          ? "Storage limit exceeded. Free space or remove a game first."
          : (setupMessage(rpcError) ?? rpcError.message),
      },
      { status: quotaError ? 409 : 500 },
    );
  }

  return Response.json({ ok: true });
}
