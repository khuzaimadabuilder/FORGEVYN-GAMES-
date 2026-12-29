/**
 * Server-only monetization moderation data layer.
 *
 * Works with the current schema (no ad-revenue SQL changes) by using the
 * moderator-only service-role client and appending structured audit events into
 * public.moderation_actions with action='resolved' and a `[monetization:*]`
 * note prefix. Antigravity should replace this with dedicated tables/RPCs
 * (see the SQL/RPC contract in supabase/.agent/PROJECT_LOG.md Section 6).
 */

import type { SupabaseClient } from "@supabase/supabase-js";

export const AUDIT_PREFIX = "[monetization:";

export type MonetizationDevRow = {
  id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  monetization_status: string;
  balance: number;
  total_plays: number;
  total_active_seconds: number;
  requested_at: string | null;
};

export type MonetizationThreadEntry = {
  id: string;
  devId: string;
  authorId: string;
  authorRole: "mod" | "dev";
  text: string;
  receipts: string[];
  createdAt: string;
};

export type PayoutLogEntry = {
  id: string;
  devId: string;
  amount: number;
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
  const [profilesResult, payoutsResult, actionsResult] = await Promise.all([
    admin
      .from("developer_profiles")
      .select(
        "id, monetization_status, requested_at, profiles!inner(id, username, display_name, avatar_url, balance), game_play_stats(plays, active_play_seconds)",
      )
      .order("id"),
    admin
      .from("payouts")
      .select("id, creator_id, amount, status, created_at")
      .order("created_at", { ascending: false })
      .limit(100),
    admin
      .from("moderation_actions")
      .select("id, moderator_id, note, created_at")
      .ilike("note", `${AUDIT_PREFIX}%`)
      .order("created_at", { ascending: false })
      .limit(500),
  ]);

  if (profilesResult.error) throw new Error(profilesResult.error.message);
  if (payoutsResult.error) throw new Error(payoutsResult.error.message);
  if (actionsResult.error) throw new Error(actionsResult.error.message);

  type ProfileMetric = {
    plays: number | string;
    active_play_seconds: number | string;
  };
  type JoinedProfile = {
    id: string;
    username: string;
    display_name: string | null;
    avatar_url: string | null;
    balance: number | string | null;
  };
  type RawDevRow = {
    id: string;
    monetization_status: string;
    requested_at: string | null;
    profiles: JoinedProfile | JoinedProfile[];
    game_play_stats: ProfileMetric[] | null;
  };

  const asOne = <T,>(value: T | T[]): T =>
    Array.isArray(value) ? value[0] : value;

  const developers: MonetizationDevRow[] = ((profilesResult.data ?? []) as unknown as RawDevRow[])
    .map((row) => {
      const profile = asOne(row.profiles);
      if (!profile) return null;
      const stats = row.game_play_stats ?? [];
      return {
        id: row.id,
        username: profile.username,
        display_name: profile.display_name ?? null,
        avatar_url: profile.avatar_url ?? null,
        monetization_status: row.monetization_status,
        balance: Number(profile.balance ?? 0),
        total_plays: stats.reduce((sum, stat) => sum + Number(stat.plays ?? 0), 0),
        total_active_seconds: stats.reduce(
          (sum, stat) => sum + Number(stat.active_play_seconds ?? 0),
          0,
        ),
        requested_at: row.requested_at ?? null,
      };
    })
    .filter((row): row is MonetizationDevRow => row !== null);

  const actions = (actionsResult.data ?? []) as AuditRow[];
  const thread: MonetizationThreadEntry[] = [];
  const payouts: PayoutLogEntry[] = [];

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
        createdAt: row.created_at,
      });
    } else if (parsed.tag === "payout") {
      payouts.push({
        id: row.id,
        devId: String(parsed.data.devId ?? ""),
        amount: Number(parsed.data.amount ?? 0),
        note: String(parsed.data.note ?? ""),
        receiptPaths: asStringArray(parsed.data.receipts),
        createdAt: row.created_at,
      });
    }
  }

  return {
    developers,
    payouts,
    thread: thread.reverse(),
  };
}

/** Best-effort daily receipt count per developer (UTC day). */
export async function dailyReceiptCount(
  admin: SupabaseClient,
  devId: string,
): Promise<number> {
  const start = new Date();
  start.setUTCHours(0, 0, 0, 0);

  const { data, error } = await admin
    .from("moderation_actions")
    .select("note")
    .ilike("note", `${AUDIT_PREFIX}%`)
    .gte("created_at", start.toISOString());

  if (error || !data) return 0;

  let count = 0;
  for (const row of data as Array<{ note: string }>) {
    const parsed = parseAuditNote(row.note);
    if (!parsed || String(parsed.data.devId ?? "") !== devId) continue;
    count += asStringArray(parsed.data.receipts).length;
  }
  return count;
}

/** Verify that a private receipt path belongs to the given developer. */
export async function receiptBelongsToDev(
  admin: SupabaseClient,
  devId: string,
  storagePath: string,
): Promise<boolean> {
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
