/**
 * Server-only monetization moderation data layer.
 *
 * Uses the backend-authoritative tables introduced by
 * supabase/monetization-foundation.sql (payouts with tax-at-payout-time,
 * mod_support_threads/messages/attachments, payout-receipts and
 * mod-support-images buckets). Keeps a graceful fallback to `[monetization:*]`
 * structured notes in moderation_actions for pre-migration history.
 */

import type { SupabaseClient } from "@supabase/supabase-js";

export const AUDIT_PREFIX = "[monetization:";
export const PAYOUT_BUCKET = "payout-receipts";
export const SUPPORT_BUCKET = "mod-support-images";

export type MonetizationDevRow = {
  id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  monetization_status: string;
  is_monetized: boolean;
  is_founding_dev: boolean;
  founding_dev_number: number | null;
  balance: number;
  total_plays: number;
  total_active_seconds: number;
  requested_at: string | null;
};

export type MonetizationThreadEntry = {
  id: string;
  threadId?: string | null;
  devId: string;
  authorId: string;
  authorRole: "mod" | "dev";
  text: string;
  receipts: string[];
  receiptBucket?: string;
  createdAt: string;
};

export type PayoutLogEntry = {
  id: string;
  devId: string;
  amount: number;
  grossAmount: number;
  taxWithheldAmount: number;
  netPaidAmount: number | null;
  status: string;
  note: string;
  receiptPaths: string[];
  createdAt: string;
};

export type MonetizationState = {
  developers: MonetizationDevRow[];
  payouts: PayoutLogEntry[];
  thread: MonetizationThreadEntry[];
};

export type MonetizationEventTag =
  | "approved"
  | "rejected"
  | "unmonetized"
  | "payout"
  | "thread";

type AuditRow = {
  id: string;
  moderator_id: string | null;
  note: string;
  created_at: string;
};

function parseAuditNote(note: string): { tag: string; data: Record<string, unknown> } | null {
  if (!note.startsWith(AUDIT_PREFIX)) return null;
  const end = note.indexOf("]");
  if (end < 0) return null;
  const tag = note.slice(AUDIT_PREFIX.length, end);
  try {
    const data = JSON.parse(note.slice(end + 1).trim()) as Record<string, unknown>;
    return { tag, data };
  } catch {
    return null;
  }
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.length > 0);
}

export async function appendMonetizationEvent(
  admin: SupabaseClient,
  event: {
    moderatorId: string | null;
    devId: string;
    tag: MonetizationEventTag;
    payload: Record<string, unknown>;
  },
): Promise<{ ok: boolean; error?: string }> {
  const note = `${AUDIT_PREFIX}${event.tag}] ${JSON.stringify({
    devId: event.devId,
    ...event.payload,
  })}`.slice(0, 4000);

  const { error } = await admin.from("moderation_actions").insert({
    moderator_id: event.moderatorId,
    action: "resolved",
    note,
    email_sent: event.payload.emailSent === true,
  });

  return error ? { ok: false, error: error.message } : { ok: true };
}

export async function readMonetizationState(
  admin: SupabaseClient,
): Promise<MonetizationState> {
  // Fetch developer_profiles columns only, then load profiles and play stats
  // by ID in separate queries. developer_profiles has multiple FKs to profiles
  // (monetization_reviewed_by / monetized_by / unmonetized_by) plus the
  // id -> auth.users -> profiles path, so embedded `profiles!inner(...)` is
  // ambiguous in PostgREST and would break on any future FK addition.
  const devResult = await admin
    .from("developer_profiles")
    .select(
      "id, monetization_status, is_monetized, is_founding_dev, founding_dev_number",
    )
    .order("id");

  type RawDevRow = {
    id: string;
    monetization_status: string;
    is_monetized?: boolean;
    is_founding_dev?: boolean;
    founding_dev_number?: number | null;
  };
  type JoinedProfile = {
    id: string;
    username: string;
    display_name: string | null;
    avatar_url: string | null;
    balance: number | string | null;
  };
  type ProfileMetric = {
    creator_id: string;
    plays: number | string;
    active_play_seconds: number | string;
  };

  let devRows = (devResult.data ?? []) as unknown as RawDevRow[];
  if (devResult.error?.code === "PGRST204") {
    // Graceful fallback before monetization-foundation.sql is applied.
    const fallback = await admin
      .from("developer_profiles")
      .select("id, monetization_status")
      .order("id");
    if (fallback.error) throw new Error(fallback.error.message);
    devRows = (fallback.data ?? []) as unknown as RawDevRow[];
  } else if (devResult.error) {
    throw new Error(devResult.error.message);
  }
  const devIds = devRows.map((row) => row.id);

  const [profilesResult, statsResult, appsResult, payoutsResult, actionsResult] =
    await Promise.all([
    devIds.length > 0
      ? admin
          .from("profiles")
          .select("id, username, display_name, avatar_url, balance")
          .in("id", devIds)
      : Promise.resolve({ data: [] as JoinedProfile[], error: null }),
    devIds.length > 0
      ? admin
          .from("game_play_stats")
          .select("creator_id, plays, active_play_seconds")
          .in("creator_id", devIds)
      : Promise.resolve({ data: [] as ProfileMetric[], error: null }),
    devIds.length > 0
      ? admin
          .from("monetization_applications")
          .select("creator_id, created_at")
          .in("creator_id", devIds)
          .order("created_at", { ascending: false })
      : Promise.resolve({ data: [] as Array<{ creator_id: string; created_at: string }>, error: null }),
    (async () => {
      const full = await admin
        .from("payouts")
        .select(
          "id, creator_id, amount, gross_amount, tax_withheld_amount, net_paid_amount, status, receipt_storage_path, rejection_reason, created_at",
        )
        .order("created_at", { ascending: false })
        .limit(100);
      if (full.error?.code === "PGRST204") {
        return admin
          .from("payouts")
          .select("id, creator_id, amount, status, created_at")
          .order("created_at", { ascending: false })
          .limit(100);
      }
      return full;
    })(),
    admin
      .from("moderation_actions")
      .select("id, moderator_id, note, created_at")
      .ilike("note", `${AUDIT_PREFIX}%`)
      .order("created_at", { ascending: false })
      .limit(500),
  ]);

  if (profilesResult.error) throw new Error(profilesResult.error.message);
  if (statsResult.error) throw new Error(statsResult.error.message);
  if (appsResult.error) throw new Error(appsResult.error.message);
  if (payoutsResult.error) throw new Error(payoutsResult.error.message);
  if (actionsResult.error) throw new Error(actionsResult.error.message);

  const profileById = new Map(
    ((profilesResult.data ?? []) as unknown as JoinedProfile[]).map((row) => [row.id, row]),
  );
  const statsByCreator = new Map<string, ProfileMetric[]>();
  for (const row of (statsResult.data ?? []) as unknown as ProfileMetric[]) {
    const list = statsByCreator.get(row.creator_id) ?? [];
    list.push(row);
    statsByCreator.set(row.creator_id, list);
  }
  const requestedAtByCreator = new Map<string, string>();
  for (const row of (appsResult.data ?? []) as unknown as Array<{
    creator_id: string;
    created_at: string;
  }>) {
    if (!requestedAtByCreator.has(row.creator_id)) {
      requestedAtByCreator.set(row.creator_id, row.created_at);
    }
  }

  const developers: MonetizationDevRow[] = devRows
    .map((row) => {
      const profile = profileById.get(row.id);
      if (!profile) return null;
      const stats = statsByCreator.get(row.id) ?? [];
      return {
        id: row.id,
        username: profile.username,
        display_name: profile.display_name ?? null,
        avatar_url: profile.avatar_url ?? null,
        monetization_status: row.monetization_status,
        is_monetized: Boolean(
          row.is_monetized ?? row.monetization_status === "approved",
        ),
        is_founding_dev: Boolean(row.is_founding_dev),
        founding_dev_number:
          typeof row.founding_dev_number === "number"
            ? row.founding_dev_number
            : null,
        balance: Number(profile.balance ?? 0),
        total_plays: stats.reduce((sum, stat) => sum + Number(stat.plays ?? 0), 0),
        total_active_seconds: stats.reduce(
          (sum, stat) => sum + Number(stat.active_play_seconds ?? 0),
          0,
        ),
        requested_at: requestedAtByCreator.get(row.id) ?? null,
      };
    })
    .filter((row): row is MonetizationDevRow => row !== null);

  const actions = (actionsResult.data ?? []) as AuditRow[];
  const thread: MonetizationThreadEntry[] = [];
  const legacyPayoutEvents: PayoutLogEntry[] = [];

  for (const row of actions) {
    const parsed = parseAuditNote(row.note);
    if (!parsed) continue;

    if (parsed.tag === "thread") {
      thread.push({
        id: row.id,
        devId: String(parsed.data.devId ?? ""),
        authorId: String(parsed.data.authorId ?? row.moderator_id ?? ""),
        authorRole: parsed.data.authorRole === "dev" ? "dev" : "mod",
        text: String(parsed.data.text ?? ""),
        receipts: asStringArray(parsed.data.receipts),
        receiptBucket: SUPPORT_BUCKET,
        createdAt: row.created_at,
      });
    } else if (parsed.tag === "payout") {
      legacyPayoutEvents.push({
        id: row.id,
        devId: String(parsed.data.devId ?? ""),
        amount: Number(parsed.data.amount ?? 0),
        grossAmount: Number(parsed.data.amount ?? 0),
        taxWithheldAmount: 0,
        netPaidAmount: null,
        status: "paid",
        note: String(parsed.data.note ?? ""),
        receiptPaths: asStringArray(parsed.data.receipts),
        createdAt: row.created_at,
      });
    }
  }

  // First-class mod_support_* tables (post-migration).
  const [messagesResult, attachmentsResult] = await Promise.all([
    admin
      .from("mod_support_messages")
      .select("id, thread_id, sender_id, sender_role, body, created_at")
      .order("created_at", { ascending: false })
      .limit(200),
    admin
      .from("mod_support_attachments")
      .select("id, message_id, thread_id, uploader_role, storage_path, created_at")
      .order("created_at", { ascending: false })
      .limit(200),
  ]);

  const supportMessages = messagesResult.error
    ? []
    : ((messagesResult.data ?? []) as Array<{
        id: string;
        thread_id: string;
        sender_id: string;
        sender_role: string;
        body: string;
        created_at: string;
      }>);
  const supportAttachments = attachmentsResult.error
    ? []
    : ((attachmentsResult.data ?? []) as Array<{
        id: string;
        message_id: string;
        thread_id: string;
        uploader_role: string;
        storage_path: string;
        created_at: string;
      }>);

  const threadsResult = await admin
    .from("mod_support_threads")
    .select("id, developer_id")
    .limit(200);
  const threads = threadsResult.error
    ? []
    : ((threadsResult.data ?? []) as Array<{ id: string; developer_id: string }>);
  const threadDevById = new Map(threads.map((t) => [t.id, t.developer_id]));

  const supportThread: MonetizationThreadEntry[] = supportMessages.map((msg) => ({
    id: msg.id,
    threadId: msg.thread_id,
    devId: threadDevById.get(msg.thread_id) ?? "",
    authorId: msg.sender_id,
    authorRole: msg.sender_role === "moderator" ? "mod" : "dev",
    text: msg.body,
    receipts: supportAttachments
      .filter((a) => a.message_id === msg.id)
      .map((a) => a.storage_path),
    receiptBucket: SUPPORT_BUCKET,
    createdAt: msg.created_at,
  }));

  const mergedThread = [...thread, ...supportThread].sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt),
  );

  const payouts: PayoutLogEntry[] = (
    (payoutsResult.data ?? []) as Array<{
      id: string;
      creator_id: string;
      amount: number | string;
      gross_amount: number | string | null;
      tax_withheld_amount: number | string | null;
      net_paid_amount: number | string | null;
      status: string;
      receipt_storage_path: string | null;
      rejection_reason?: string | null;
      created_at: string;
    }>
  ).map((row) => ({
    id: row.id,
    devId: row.creator_id,
    amount: Number(row.amount ?? 0),
    grossAmount: Number(row.gross_amount ?? row.amount ?? 0),
    taxWithheldAmount: Number(row.tax_withheld_amount ?? 0),
    netPaidAmount:
      row.net_paid_amount === null || row.net_paid_amount === undefined
        ? null
        : Number(row.net_paid_amount),
    status: row.status,
    note: row.rejection_reason ?? "",
    receiptPaths: row.receipt_storage_path ? [row.receipt_storage_path] : [],
    createdAt: row.created_at,
  }));

  return {
    developers,
    payouts: [...payouts, ...legacyPayoutEvents],
    thread: mergedThread,
  };
}

/** Best-effort daily receipt count per developer (UTC day). */
export async function dailyReceiptCount(
  admin: SupabaseClient,
  devId: string,
): Promise<number> {
  const { data, error } = await admin.rpc("mod_support_dev_images_used_today", {
    p_user_id: devId,
  });
  if (!error && typeof data === "number") return data;

  const start = new Date();
  start.setUTCHours(0, 0, 0, 0);

  const { data: rows, error: fallbackError } = await admin
    .from("moderation_actions")
    .select("note")
    .ilike("note", `${AUDIT_PREFIX}%`)
    .gte("created_at", start.toISOString());

  if (fallbackError || !rows) return 0;

  let count = 0;
  for (const row of rows as Array<{ note: string }>) {
    const parsed = parseAuditNote(row.note);
    if (!parsed || String(parsed.data.devId ?? "") !== devId) continue;
    count += asStringArray(parsed.data.receipts).length;
  }
  return count;
}

/** Verify a private mod-support receipt path belongs to the given developer. */
export async function receiptBelongsToDev(
  admin: SupabaseClient,
  devId: string,
  storagePath: string,
): Promise<boolean> {
  const { data: attachment } = await admin
    .from("mod_support_attachments")
    .select("id, thread_id")
    .eq("storage_path", storagePath)
    .maybeSingle();

  if (attachment) {
    const { data: thread } = await admin
      .from("mod_support_threads")
      .select("developer_id")
      .eq("id", (attachment as { thread_id: string }).thread_id)
      .maybeSingle();
    return (thread as { developer_id?: string } | null)?.developer_id === devId;
  }

  const { data, error } = await admin
    .from("moderation_actions")
    .select("note")
    .ilike("note", `${AUDIT_PREFIX}%`)
    .contains("note", storagePath)
    .limit(20);

  if (error || !data) return false;

  return (data as Array<{ note: string }>).some((row) => {
    const parsed = parseAuditNote(row.note);
    return (
      parsed !== null &&
      String(parsed.data.devId ?? "") === devId &&
      asStringArray(parsed.data.receipts).includes(storagePath)
    );
  });
}
