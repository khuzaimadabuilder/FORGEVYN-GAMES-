import { createClient } from "@supabase/supabase-js";
import { getAdminSupabase } from "@/lib/supabase/admin";
import {
  appendMonetizationEvent,
  readMonetizationState,
  receiptBelongsToDev,
} from "@/lib/moderation/monetization";

/**
 * GET/POST /api/studio/monetization-inbox
 *
 * Studio Moderation inbox for approved (monetized) developers only.
 * Unmonetized developers are rejected with 403 and cannot message moderators or
 * attach receipts. Receipt quota (3 images/day) is enforced in
 * /api/moderation/receipts before these paths are accepted here.
 */

async function verifyApprovedDeveloper(request: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  if (!url || !key) {
    return { error: Response.json({ error: "Supabase is not configured." }, { status: 500 }) };
  }

  const token = (request.headers.get("authorization") ?? "")
    .replace(/^Bearer\s+/i, "")
    .trim();

  if (!token) {
    return { error: Response.json({ error: "Sign in again." }, { status: 401 }) };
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
    return { error: Response.json({ error: "Sign in again." }, { status: 401 }) };
  }

  const { data: dev } = await supabase
    .from("developer_profiles")
    .select("monetization_status")
    .eq("id", user.id)
    .maybeSingle();

  if (dev?.monetization_status !== "approved") {
    return {
      error: Response.json(
        { error: "Only monetized developers can message moderation." },
        { status: 403 },
      ),
    };
  }

  return { user };
}

export async function GET(request: Request) {
  const auth = await verifyApprovedDeveloper(request);
  if ("error" in auth) return auth.error;

  try {
    const state = await readMonetizationState(getAdminSupabase());
    return Response.json({
      ok: true,
      thread: state.thread.filter((entry) => entry.devId === auth.user.id),
      payouts: state.payouts.filter((entry) => entry.devId === auth.user.id),
    });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Could not load your inbox." },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  const auth = await verifyApprovedDeveloper(request);
  if ("error" in auth) return auth.error;

  const body = (await request.json().catch(() => null)) as {
    text?: unknown;
    receipts?: unknown;
  } | null;

  const text = typeof body?.text === "string" ? body.text.trim().slice(0, 2000) : "";
  const rawReceipts = Array.isArray(body?.receipts) ? body.receipts : [];
  const receipts = rawReceipts
    .filter((item): item is string => typeof item === "string" && item.length < 300)
    .slice(0, 3);

  if (!text && receipts.length === 0) {
    return Response.json({ error: "Write a message or attach a receipt." }, { status: 400 });
  }

  const admin = getAdminSupabase();

  for (const path of receipts) {
    if (!(await receiptBelongsToDev(admin, auth.user.id, path))) {
      return Response.json(
        { error: "A receipt does not belong to your account." },
        { status: 400 },
      );
    }
  }

  await appendMonetizationEvent(admin, {
    moderatorId: null,
    devId: auth.user.id,
    tag: "thread",
    payload: {
      authorId: auth.user.id,
      authorRole: "dev",
      text,
      receipts,
    },
  });

  // In-app notice to the moderator roster (no email — free tier is reserved).
  const { data: mods } = await admin.from("moderators").select("user_id");
  for (const mod of (mods ?? []) as Array<{ user_id: string }>) {
    await admin.rpc("create_moderation_notification", {
      p_user_id: mod.user_id,
      p_title: "New message from a monetized developer",
      p_body: text.slice(0, 300) || "A receipt was attached.",
      p_data: { action: "reply", devId: auth.user.id },
    });
  }

  return Response.json({ ok: true });
}
