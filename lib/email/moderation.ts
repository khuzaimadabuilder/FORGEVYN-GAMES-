/**
 * Server-only Resend helper for moderation / monetization notices.
 *
 * The Resend free tier allows 100 emails per month. Every send is checked
 * against a conservative monthly cap counted from our own audit log and uses a
 * stable Idempotency-Key so repeated moderator clicks cannot send duplicates.
 * Callers must always deliver an in-app notification first: email is best-effort
 * and silently falls back when capped, unconfigured, or rejected.
 */

import { getAdminSupabase } from "@/lib/supabase/admin";

export const MONTHLY_EMAIL_CAP = 100;

export type ModerationEmailKind =
  | "monetization_approved"
  | "monetization_unmonetized"
  | "warning"
  | "ban";

export type ModerationEmailInput = {
  to: string;
  kind: ModerationEmailKind;
  subject: string;
  heading: string;
  paragraphs: string[];
  /** Stable key to dedupe repeated sends for the same event/person. */
  dedupeKey?: string;
};

export type ModerationEmailResult = {
  sent: boolean;
  reason?: "not_configured" | "monthly_cap_reached" | "deduped" | "provider_error";
  warning?: string;
};

const EMAIL_STYLE =
  "margin:0;background:#060913;color:#e2e8f0;font-family:Arial,Helvetica,sans-serif;line-height:1.6";

function escapeHtml(value: string): string {
  const replacements: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  };
  return value.replace(/[&<>"']/g, (char) => replacements[char] ?? char);
}

function buildHtml(heading: string, paragraphs: string[]): string {
  const body = paragraphs
    .map((paragraph) => `<p style="margin:0 0 12px">${escapeHtml(paragraph).replace(/\r?\n/g, "<br />")}</p>`)
    .join("");

  return `<!doctype html>
<html>
  <body style="${EMAIL_STYLE}">
    <div style="max-width:560px;margin:0 auto;padding:32px 24px">
      <div style="border:1px solid rgba(255,255,255,0.10);border-radius:18px;background:#0b1424;padding:24px">
        <p style="margin:0 0 8px;color:#22c55e;font-size:12px;font-weight:700;letter-spacing:0.16em;text-transform:uppercase">ForgeVyn</p>
        <h1 style="margin:0 0 16px;color:#ffffff;font-size:22px">${escapeHtml(heading)}</h1>
        ${body}
        <p style="margin:24px 0 0;color:#94a3b8;font-size:13px">— The ForgeVyn Team</p>
      </div>
    </div>
  </body>
</html>`;
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(bytes))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function monthlySentCount(): Promise<number | null> {
  try {
    const admin = getAdminSupabase();
    const monthStart = new Date();
    monthStart.setUTCDate(1);
    monthStart.setUTCHours(0, 0, 0, 0);

    const { count, error } = await admin
      .from("moderation_actions")
      .select("id", { count: "exact", head: true })
      .eq("email_sent", true)
      .gte("created_at", monthStart.toISOString());

    return error ? null : (count ?? 0);
  } catch {
    return null;
  }
}

export async function sendModerationEmail(
  input: ModerationEmailInput,
): Promise<ModerationEmailResult> {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM_EMAIL;
  const to = input.to.trim();

  if (!key || !from || !to) {
    return { sent: false, reason: "not_configured" };
  }

  const sentThisMonth = await monthlySentCount();
  if (sentThisMonth !== null && sentThisMonth >= MONTHLY_EMAIL_CAP) {
    console.warn("[moderation-email] monthly cap reached; using in-app fallback", {
      kind: input.kind,
      sentThisMonth,
    });
    return {
      sent: false,
      reason: "monthly_cap_reached",
      warning: "Monthly email cap reached — the in-app notification was delivered instead.",
    };
  }

  const day = new Date().toISOString().slice(0, 10);
  const fingerprint = await sha256Hex(
    `${input.kind}|${to}|${input.dedupeKey ?? input.subject}|${day}`,
  );
  const subject = input.subject.replace(/[\r\n]+/g, " ").slice(0, 160);
  const text = [input.heading, "", ...input.paragraphs].join("\n");

  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `fv-mod-${fingerprint.slice(0, 48)}`,
      },
      body: JSON.stringify({
        from,
        to: [to],
        subject,
        text,
        html: buildHtml(input.heading, input.paragraphs),
      }),
    });

    if (!response.ok) {
      const providerError = (await response
        .json()
        .catch(() => null)) as { message?: string } | null;
      const message = providerError?.message ?? `Resend HTTP ${response.status}`;
      const deduped = /idempotenc|duplicate/i.test(message);
      console.warn("[moderation-email] provider rejected send", {
        kind: input.kind,
        status: response.status,
        message,
      });
      return {
        sent: false,
        reason: deduped ? "deduped" : "provider_error",
        warning: `Email skipped (${deduped ? "duplicate" : "provider error"}) — in-app notification still delivered.`,
      };
    }

    return { sent: true };
  } catch (error) {
    console.warn("[moderation-email] network error", {
      kind: input.kind,
      message: error instanceof Error ? error.message : "unknown",
    });
    return {
      sent: false,
      reason: "provider_error",
      warning: "Email could not be sent — in-app notification still delivered.",
    };
  }
}

/** Shared wording for monetization emails so legal notices stay consistent. */
export function monetizationApprovedParagraphs(username: string): string[] {
  return [
    `Hi @${username},`,
    "Your ForgeVyn developer account is now approved for the monetization program.",
    "You can now use the Moderation inbox inside Studio to coordinate payouts and attach receipts.",
    "The 35% platform / 65% developer ad-point split is calculated before tax. Taxes are handled at payout time according to your country of tax residency, not pre-split from the ad pool, so the pre-tax amount shown in Studio is not your final after-tax payout. Payouts are subject to review and adjustment.",
    "Please read the developer terms before your first payout: https://forgevyn.com/terms",
    "Minimum payout is $50. Earnings from deleted or banned games are forfeited.",
  ];
}

export function monetizationUnmonetizedParagraphs(username: string): string[] {
  return [
    `Hi @${username},`,
    "Your ForgeVyn developer account is no longer in the monetization program.",
    "Your Studio Moderation inbox and receipt uploads are now unavailable. Any pending payout is subject to review and adjustment under the Terms of Service: https://forgevyn.com/terms",
    "If you believe this was a mistake, reply to support@forgevyn.com.",
  ];
}
