import { createClient } from "@supabase/supabase-js";
import { getAdminSupabase, hasAdminCredentials } from "@/lib/supabase/admin";
import { pushConfigured, sendWebPush, type PushMessage } from "@/lib/push/server";

/**
 * POST /api/push/send
 *
 * Sends a Web Push for a newly inserted notifications row. Called by a
 * Supabase Database Webhook on public.notifications INSERT (header
 * x-push-secret: <PUSH_DISPATCH_SECRET>) or by a signed-in user to test their
 * own device.
 *
 * Body (webhook): { type: "INSERT", table: "notifications", record: { … } }
 * Body (test):    { test: true }
 */

const PUSH_TYPES = new Set([
  "message_request",
  "message_accepted",
  "game_like",
  "moderation_warning",
]);

type NotificationRecord = {
  user_id?: unknown;
  type?: unknown;
  title?: unknown;
  body?: unknown;
  data?: unknown;
};

function str(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function urlFor(type: string, data: Record<string, unknown>): string {
  const conversationId =
    typeof data.conversationId === "string" ? data.conversationId : "";
  const gameId = typeof data.gameId === "string" ? data.gameId : "";

  if (type === "message_request" || type === "message_accepted") {
    return conversationId ? `/messages/${conversationId}` : "/messages";
  }
  if (type === "game_like") {
    return gameId ? `/?start=${gameId}` : "/notifications";
  }
  if (type === "moderation_warning") return "/notifications";
  return "/notifications";
}

export async function POST(request: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  if (!url || !key) {
    return Response.json(
      { error: "Push is not configured on the server." },
      { status: 500 },
    );
  }

  const body = (await request.json().catch(() => null)) as
    | {
        type?: unknown;
        table?: unknown;
        record?: unknown;
        test?: unknown;
        kind?: unknown;
        conversationId?: unknown;
        senderId?: unknown;
        recipientIds?: unknown;
        preview?: unknown;
      }
    | null;

  if (!body) return Response.json({ error: "Invalid request." }, { status: 400 });

  const authorization = request.headers.get("authorization") ?? "";
  const token = authorization.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length).trim()
    : "";
  const dispatchSecret = process.env.PUSH_DISPATCH_SECRET;
  const providedSecret = request.headers.get("x-push-secret");
  const serviceKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.SUPABASE_SECRET_KEY;

  const isWebhookCall = dispatchSecret
    ? providedSecret === dispatchSecret
    : Boolean(serviceKey && token === serviceKey);

  if (isWebhookCall) {
    // New direct message from the pg_net trigger on public.messages.
    if (str(body.kind, 40) === "new_message") {
      const conversationId = str(body.conversationId, 80);
      const senderId = str(body.senderId, 80);
      const recipientIds = Array.isArray(body.recipientIds)
        ? body.recipientIds
            .filter((id): id is string => typeof id === "string" && id.length > 0)
            .slice(0, 50)
        : [];

      if (!conversationId || !senderId || recipientIds.length === 0) {
        return Response.json(
          { error: "Missing message push fields." },
          { status: 400 },
        );
      }

      return sendNewMessage({ conversationId, senderId, recipientIds });
    }

    const record = (
      body.record && typeof body.record === "object" ? body.record : body
    ) as NotificationRecord;

    const type = str(record.type, 60);
    const userId = str(record.user_id, 80);

    // Not every notification needs a push.
    if (!PUSH_TYPES.has(type) || !userId) {
      return Response.json({ ok: true, skipped: true, sent: 0 });
    }

    const data =
      record.data && typeof record.data === "object"
        ? (record.data as Record<string, unknown>)
        : {};

    return sendToUser(userId, {
      title: str(record.title, 160) || "ForgeVyn",
      body: str(record.body, 1000),
      url: urlFor(type, data),
      tag: `${type}:${str(data.conversationId, 80) || str(data.gameId, 80) || type}`,
    });
  }

  // Non-webhook callers may only test their own subscription.
  if (!token) {
    return Response.json(
      { error: "Sign in to test notifications." },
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

  return sendToUser(user.id, {
    title: "ForgeVyn",
    body: "Notifications are working on this device.",
    url: "/settings/messaging",
    tag: `test:${Date.now()}`,
  });
}

type DeliveryCounts = { sent: number; expired: number; failed: number };

function unconfigured(): Response {
  return Response.json(
    {
      error:
        "Push is not configured on the server. Set VAPID_PRIVATE_KEY and SUPABASE_SERVICE_ROLE_KEY.",
    },
    { status: 500 },
  );
}

async function deliverToUser(
  userId: string,
  message: PushMessage,
): Promise<DeliveryCounts> {
  const admin = getAdminSupabase();
  const { data: subscriptions } = await admin
    .from("push_subscriptions")
    .select("endpoint, p256dh, auth")
    .eq("user_id", userId);

  const counts: DeliveryCounts = { sent: 0, expired: 0, failed: 0 };

  for (const subscription of subscriptions ?? []) {
    const result = await sendWebPush(subscription, message);

    if (result === "sent") counts.sent += 1;
    else if (result === "expired") {
      counts.expired += 1;
      // Expired endpoints are useless; remove them so they stop being retried.
      await admin
        .from("push_subscriptions")
        .delete()
        .eq("endpoint", subscription.endpoint);
    } else counts.failed += 1;
  }

  return counts;
}

async function sendToUser(
  userId: string,
  message: PushMessage,
): Promise<Response> {
  if (!hasAdminCredentials() || !pushConfigured()) return unconfigured();

  const counts = await deliverToUser(userId, message);
  return Response.json({ ok: true, ...counts });
}

/**
 * Fan out a generic "New message" push to the conversation participants.
 * Skips the sender, anyone who turned message pushes off, and anyone who was
 * active in the last 60 seconds. The payload never contains message text.
 */
async function sendNewMessage(input: {
  conversationId: string;
  senderId: string;
  recipientIds: string[];
}): Promise<Response> {
  if (!hasAdminCredentials() || !pushConfigured()) return unconfigured();

  const admin = getAdminSupabase();
  const targets = [...new Set(input.recipientIds)].filter(
    (id) => id !== input.senderId,
  );

  if (targets.length === 0) {
    return Response.json({ ok: true, sent: 0, expired: 0, failed: 0, skipped: 0 });
  }

  const [{ data: sender }, { data: preferences }, { data: presence }] =
    await Promise.all([
      admin.from("profiles").select("username").eq("id", input.senderId).maybeSingle(),
      admin
        .from("profiles")
        .select("id, push_message_notifications")
        .in("id", targets),
      admin
        .from("conversation_participants")
        .select("user_id, last_seen_at")
        .eq("conversation_id", input.conversationId)
        .in("user_id", targets),
    ]);

  const wantsPush = new Map(
    (preferences ?? []).map((row) => [
      row.id as string,
      row.push_message_notifications !== false,
    ]),
  );

  const cutoff = Date.now() - 60 * 1000;
  const recentlySeen = new Set(
    (presence ?? [])
      .filter(
        (row) =>
          typeof row.last_seen_at === "string" &&
          Date.parse(row.last_seen_at) > cutoff,
      )
      .map((row) => row.user_id as string),
  );

  const senderName = sender?.username ?? "Someone";
  const message: PushMessage = {
    title: "New message",
    body: `@${senderName} sent you a message`,
    url: `/messages/${input.conversationId}`,
    tag: `dm:${input.conversationId}`,
  };

  const totals = { sent: 0, expired: 0, failed: 0, skipped: 0 };

  for (const userId of targets) {
    if (!wantsPush.get(userId) || recentlySeen.has(userId)) {
      totals.skipped += 1;
      continue;
    }

    const counts = await deliverToUser(userId, message);
    totals.sent += counts.sent;
    totals.expired += counts.expired;
    totals.failed += counts.failed;
  }

  return Response.json({ ok: true, ...totals });
}
