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
 * Studio Moderation inbox for approved (monetized) developers only. Uses the
 * backend-authoritative `create_mod_support_thread` and
 * `send_mod_support_message` RPCs when available, with a graceful fallback to
 * structured audit notes before the migration is applied.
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
    .select("is_monetized, monetization_status")
    .eq("id", user.id)
    .maybeSingle();

  const approved =
    Boolean(dev?.is_monetized) || dev?.monetization_status === "approved";

  if (!approved) {
    return {
      error: Response.json(
        { error: "Only monetized developers can message moderation." },
        { status: 403 },
      ),
    };
  }

  return { user, supabase };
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
    threadId?: unknown;
    receipts?: unknown;
  } | null;

  const text = typeof body?.text === "string" ? body.text.trim().slice(0, 2000) : "";
  const threadId = typeof body?.threadId === "string" ? body.threadId : "";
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

  const attachments = receipts.map((path) => ({
    storage_path: path,
    mime_type: path.endsWith(".png")
      ? "image/png"
      : path.endsWith(".webp")
        ? "image/webp"
        : "image/jpeg",
    byte_size: 1,
  }));

  // Prefer the SQL-enforced 3-images/day and monetized-dev checks.
  let activeThreadId = threadId;
  let rpcError: { message: string } | null = null;
  let sentMessage: unknown = null;

  if (!activeThreadId) {
    const { data: createdId, error: createError } = await auth.supabase.rpc(
      "create_mod_support_thread",
      {
        p_subject: text.slice(0, 120) || "Payout support",
        p_body: text || "Receipt attached.",
      },
    );
    if (createError) {
      rpcError = createError;
    } else {
      activeThreadId = String(createdId);
      if (attachments.length > 0) {
        const attachResult = await auth.supabase.rpc("send_mod_support_message", {
          p_thread_id: activeThreadId,
          p_body: "",
          p_attachments: attachments,
        });
        rpcError = attachResult.error;
        sentMessage = attachResult.data;
      }
    }
  } else {
    const result = await auth.supabase.rpc("send_mod_support_message", {
      p_thread_id: activeThreadId,
      p_body: text,
      p_attachments: attachments,
    });
    rpcError = result.error;
    sentMessage = result.data;
  }

  if (rpcError && !/could not find the function|does not exist/i.test(rpcError.message)) {
    return Response.json({ error: rpcError.message }, { status: 400 });
  }

  if (rpcError) {
    // Pre-migration fallback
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

  const { data: mods } = await admin.from("moderators").select("user_id");
  for (const mod of (mods ?? []) as Array<{ user_id: string }>) {
    await admin.rpc("create_moderation_notification", {
      p_user_id: mod.user_id,
      p_title: "New message from a monetized developer",
      p_body: text.slice(0, 300) || "A receipt was attached.",
      p_data: { action: "reply", devId: auth.user.id },
    });
  }

  return Response.json({ ok: true, messageId: sentMessage });
}
