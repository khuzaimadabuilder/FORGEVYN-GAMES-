import { createClient } from "@supabase/supabase-js";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { needsAssuranceStepUp } from "@/lib/auth-aal";

/**
 * POST /api/moderation/user
 *
 * Server-authoritative actions for user_reports and message_reports. The
 * caller's Supabase token is verified and is_moderator() is checked before any
 * notification, email, ban, deletion or audit row is written.
 */

type Body = {
  reportType?: unknown;
  reportId?: unknown;
  action?: unknown;
  targetUserId?: unknown;
  reason?: unknown;
  message?: unknown;
  messageId?: unknown;
};

const ALLOWED_ACTIONS = new Set([
  "warn",
  "ban",
  "dismiss",
  "resolve",
  "reviewing",
  "delete_message",
]);

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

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

function setupMessage(code?: string): string | null {
  if (
    code === "42P01" ||
    code === "42883" ||
    code === "PGRST202" ||
    code === "PGRST205"
  ) {
    return "Moderation isn't set up yet. Run supabase/safety-batch.sql in the Supabase SQL editor.";
  }
  return null;
}

async function sendEmail(to: string, subject: string, message: string) {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM_EMAIL;
  if (!key || !from || !to) return false;

  const safeSubject = subject.replace(/[\r\n]+/g, " ").slice(0, 150) || "ForgeVyn moderation notice";
  const html = `<div style="font-family:system-ui,sans-serif;line-height:1.6"><h2>${escapeHtml(safeSubject)}</h2><p>${escapeHtml(message).replace(/\n/g, "<br>")}</p></div>`;

  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ from, to: [to], subject: safeSubject, html, text: message }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export async function POST(request: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  if (!url || !key) {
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
    return Response.json({ error: "Sign in again to moderate." }, { status: 401 });
  }

  const body = (await request.json().catch(() => null)) as Body | null;
  if (!body) return Response.json({ error: "Invalid request." }, { status: 400 });

  const reportType = body.reportType === "user" ? "user" : body.reportType === "message" ? "message" : "";
  const reportId = text(body.reportId, 80);
  const action = text(body.action, 40);
  const targetUserId = text(body.targetUserId, 80);
  const reason = text(body.reason, 1000);
  const warningMessage = text(body.message, 4000);
  const messageId = text(body.messageId, 80);

  if (!reportType || !reportId || !targetUserId || !ALLOWED_ACTIONS.has(action)) {
    return Response.json({ error: "Choose a report and a valid action." }, { status: 400 });
  }

  if ((action === "warn" || action === "ban") && !warningMessage && !reason) {
    return Response.json(
      { error: "Add a reason or warning message before continuing." },
      { status: 400 },
    );
  }

  const supabase = createClient(url, key, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

  const { data: authData, error: authError } = await supabase.auth.getUser(token);
  if (authError || !authData.user) {
    return Response.json({ error: "Sign in again to moderate." }, { status: 401 });
  }

  const { data: moderator, error: moderatorError } = await supabase.rpc("is_moderator");
  if (moderatorError) {
    return Response.json(
      { error: setupMessage(moderatorError.code) ?? "Could not verify moderator access." },
      { status: 500 },
    );
  }
  if (!moderator) {
    return Response.json({ error: "Only moderators can do that." }, { status: 403 });
  }

  if (needsAssuranceStepUp(token)) {
    return Response.json(
      {
        error:
          "Two-factor verification is required for moderator actions. Enter your authenticator code and try again.",
      },
      { status: 403 },
    );
  }

  const table = reportType === "user" ? "user_reports" : "message_reports";
  const { data: report, error: reportError } = await supabase
    .from(table)
    .select("id, reported_user_id, reason, details, status, message_id")
    .eq("id", reportId)
    .maybeSingle();

  if (reportError || !report) {
    return Response.json(
      { error: setupMessage(reportError?.code) ?? "That report no longer exists." },
      { status: 404 },
    );
  }
  if (report.reported_user_id !== targetUserId) {
    return Response.json({ error: "The reported player does not match this report." }, { status: 400 });
  }

  const warnings: string[] = [];
  let emailSent = false;
  let notificationSent = false;

  const { data: target } = await supabase
    .from("profiles")
    .select("username")
    .eq("id", targetUserId)
    .maybeSingle();
  const targetName = `@${target?.username ?? "player"}`;

  if (action === "ban") {
    try {
      const admin = getAdminSupabase();
      const { error: banError } = await admin.auth.admin.updateUserById(targetUserId, {
        ban_duration: "876000h",
      });
      if (banError) {
        return Response.json({ error: "Could not ban that account. Try again." }, { status: 500 });
      }
    } catch {
      return Response.json(
        { error: "Account banning is not configured on the server." },
        { status: 500 },
      );
    }
  }

  if (action === "delete_message") {
    const deleteId = messageId || (report.message_id as string | null) || "";
    if (!deleteId) {
      return Response.json({ error: "No message is attached to this report." }, { status: 400 });
    }
    try {
      const admin = getAdminSupabase();
      const { error: deleteError } = await admin.from("messages").delete().eq("id", deleteId);
      if (deleteError) {
        return Response.json({ error: "Could not delete that message." }, { status: 500 });
      }
    } catch {
      return Response.json({ error: "Message deletion is not configured." }, { status: 500 });
    }
  }

  if (action === "warn" || action === "ban") {
    const title =
      action === "ban"
        ? `Account banned: ${targetName}`
        : `Moderation warning for ${targetName}`;
    const bodyText =
      action === "ban"
        ? `Your account was banned.\n\nReason: ${reason || warningMessage}`
        : `${warningMessage || reason}\n\nReport reason: ${report.reason}`;

    const { error: noticeError } = await supabase.rpc("create_moderation_notification", {
      p_user_id: targetUserId,
      p_title: title,
      p_body: bodyText,
      p_data: { action, reportType, reportId },
    });

    if (noticeError) {
      warnings.push(setupMessage(noticeError.code) ?? "The in-app notice could not be sent.");
    } else {
      notificationSent = true;
    }

    // Respect the recipient's email preference before touching Resend.
    const { data: targetPrefs } = await supabase
      .from("profiles")
      .select("email_moderation_notices, email_ban_notices")
      .eq("id", targetUserId)
      .maybeSingle();

    const wantsEmail =
      action === "ban"
        ? targetPrefs?.email_ban_notices !== false
        : targetPrefs?.email_moderation_notices !== false;

    if (wantsEmail) {
      const { data: emailRow } = await supabase.rpc("get_moderator_target_email", {
        target_user_id: targetUserId,
      });
      if (typeof emailRow === "string" && emailRow) {
        emailSent = await sendEmail(emailRow, title, bodyText);
        if (!emailSent) warnings.push("The email could not be sent.");
      }
    }
  }

  const nextStatus =
    action === "dismiss" ? "dismissed" : action === "reviewing" ? "reviewing" : "resolved";

  const { error: updateError } = await supabase
    .from(table)
    .update({
      status: nextStatus,
      reviewed_at: new Date().toISOString(),
      reviewed_by: authData.user.id,
    })
    .eq("id", reportId);

  if (updateError) {
    return Response.json(
      { error: setupMessage(updateError.code) ?? "Could not update the report." },
      { status: 500 },
    );
  }

  const auditNote =
    action === "ban"
      ? reason || warningMessage
      : action === "warn"
        ? warningMessage || reason
        : action === "delete_message"
          ? "Deleted the reported message."
          : `Report marked ${nextStatus}.`;

  const { error: auditError } = await supabase.from("moderation_actions").insert({
    moderator_id: authData.user.id,
    action: action === "delete_message" ? "dismissed" : action,
    note: auditNote.slice(0, 4000),
    email_sent: emailSent,
  });

  if (auditError) {
    warnings.push("The action could not be written to the audit log.");
  }

  return Response.json({
    ok: true,
    emailSent,
    notificationSent,
    warning: warnings.length > 0 ? warnings.join(" ") : null,
  });
}
