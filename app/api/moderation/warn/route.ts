import { createClient } from "@supabase/supabase-js";
import { needsAssuranceStepUp } from "@/lib/auth-aal";
import { sendModerationEmail } from "@/lib/email/moderation";

/**
 * POST /api/moderation/warn
 *
 * Sends a moderation warning to the developer who created a reported game.
 * The caller's Supabase access token is verified server-side and the database
 * `is_moderator()` function is checked before anything is sent. The developer
 * email is read through a moderator-only security-definer RPC, so it never
 * reaches the browser.
 *
 * Required server-side variables:
 *   RESEND_API_KEY
 *   RESEND_FROM_EMAIL
 */

const REASON_LABELS: Record<string, string> = {
  broken: "Broken / won't load",
  inappropriate: "Inappropriate content",
  spam: "Spam / misleading",
  clickbait: "Fake / clickbait thumbnail",
  other: "Other",
};

type WarnBody = {
  gameId?: unknown;
  reportId?: unknown;
  subject?: unknown;
  message?: unknown;
};

type WarnGame = {
  id: string;
  title: string;
  creator_id: string;
  is_banned: boolean;
};

type WarnReport = {
  id: string;
  game_id: string;
  reason: string;
};

type ProfileRow = {
  username: string;
};

function setupMessage(error: { code?: string }): string | null {
  if (
    error.code === "42P01" ||
    error.code === "42883" ||
    error.code === "PGRST202" ||
    error.code === "PGRST205"
  ) {
    return "Moderation isn't set up yet. Run supabase/moderation.sql in the Supabase SQL editor.";
  }

  return null;
}

export async function POST(request: Request) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const resendKey = process.env.RESEND_API_KEY;
  const fromEmail = process.env.RESEND_FROM_EMAIL;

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
      { error: "Sign in again to send a warning." },
      { status: 401 },
    );
  }

  const body = (await request.json().catch(() => null)) as WarnBody | null;

  if (!body) {
    return Response.json({ error: "Invalid request." }, { status: 400 });
  }

  const gameId = typeof body.gameId === "string" ? body.gameId : "";
  const reportId = typeof body.reportId === "string" ? body.reportId : "";
  const subject = typeof body.subject === "string" ? body.subject.trim() : "";
  const message = typeof body.message === "string" ? body.message.trim() : "";

  if (!gameId || !reportId) {
    return Response.json(
      { error: "Choose a report and a game first." },
      { status: 400 },
    );
  }

  if (!message) {
    return Response.json(
      { error: "Write a warning message before sending." },
      { status: 400 },
    );
  }

  if (message.length > 4000) {
    return Response.json(
      { error: "The warning message must be 4000 characters or fewer." },
      { status: 400 },
    );
  }

  if (subject.length > 160) {
    return Response.json(
      { error: "The email subject must be 160 characters or fewer." },
      { status: 400 },
    );
  }

  const supabase = createClient(supabaseUrl, supabaseKey, {
    global: {
      headers: { Authorization: `Bearer ${token}` },
    },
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

  const { data: moderator, error: moderatorError } =
    await supabase.rpc("is_moderator");

  if (moderatorError) {
    return Response.json(
      {
        error:
          setupMessage(moderatorError) ??
          "Could not verify moderator access. Please try again.",
      },
      { status: 500 },
    );
  }

  if (!moderator) {
    return Response.json(
      { error: "You don't have moderator access." },
      { status: 403 },
    );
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

  const { data: gameData, error: gameError } = await supabase
    .from("games")
    .select("id, title, creator_id, is_banned")
    .eq("id", gameId)
    .maybeSingle();

  if (gameError) {
    return Response.json(
      { error: "Could not load that game. Please try again." },
      { status: 500 },
    );
  }

  const game = gameData as WarnGame | null;

  if (!game) {
    return Response.json({ error: "Game not found." }, { status: 404 });
  }

  const { data: reportData, error: reportError } = await supabase
    .from("game_reports")
    .select("id, game_id, reason")
    .eq("id", reportId)
    .maybeSingle();

  if (reportError) {
    return Response.json(
      { error: "Could not load that report. Please try again." },
      { status: 500 },
    );
  }

  const report = reportData as WarnReport | null;

  if (!report) {
    return Response.json({ error: "Report not found." }, { status: 404 });
  }

  if (report.game_id !== game.id) {
    return Response.json(
      { error: "That report does not belong to this game." },
      { status: 400 },
    );
  }

  const { data: creatorData } = await supabase
    .from("profiles")
    .select("username")
    .eq("id", game.creator_id)
    .maybeSingle();

  const creatorUsername =
    (creatorData as ProfileRow | null)?.username ?? "developer";

  const reasonLabel = REASON_LABELS[report.reason] ?? "Other";

  // Always deliver the warning in the developer's in-app notification inbox.
  const notificationTitle = `Moderation warning: ${game.title}`;
  const notificationBody = [
    `Report reason: ${reasonLabel}`,
    "",
    message,
  ].join("\n");

  const { error: notificationError } = await supabase.rpc(
    "create_moderation_notification",
    {
      p_user_id: game.creator_id,
      p_title: notificationTitle,
      p_body: notificationBody,
      p_data: {
        gameId: game.id,
        reportId: report.id,
        reason: report.reason,
      },
    },
  );

  if (notificationError) {
    return Response.json(
      {
        error:
          setupMessage(notificationError) ??
          "The in-app warning could not be saved. Please try again.",
      },
      { status: 500 },
    );
  }

  const finalSubject = (
    subject || `ForgeVyn moderation warning: ${game.title}`
  )
    .replace(/[\r\n]+/g, " ")
    .slice(0, 160);

  const emailParagraphs = [
    `Hi @${creatorUsername},`,
    `A moderator reviewed a report about your game "${game.title}" on ForgeVyn.`,
    `Report reason: ${reasonLabel}`,
    "",
    "Moderator message:",
    message,
    "",
    "Please review and update the game. Repeated violations may result in the game being removed.",
  ];

  let emailSent = false;
  let emailWarning: string | null = null;

  let targetEmail: string | null = null;
  let emailOptedOut = false;

  if (resendKey && fromEmail) {
    // Respect the recipient's email preference before touching Resend.
    const { data: recipient } = await supabase
      .from("profiles")
      .select("email_moderation_notices")
      .eq("id", game.creator_id)
      .maybeSingle();

    emailOptedOut = recipient?.email_moderation_notices === false;

    if (!emailOptedOut) {
      const { data: emailData, error: emailLookupError } = await supabase.rpc(
        "get_moderator_target_email",
        { target_user_id: game.creator_id },
      );

      if (emailLookupError || typeof emailData !== "string") {
        emailWarning =
          "Warning saved to notifications. Could not look up the developer's account email.";
      } else {
        targetEmail = emailData;
      }
    }
  }

  if (emailOptedOut) {
    // The developer turned moderation emails off in Settings → Messaging.
  } else if (!resendKey || !fromEmail || !targetEmail) {
    if (!emailWarning) {
      emailWarning =
        "Warning saved to the developer's notifications. Email is not configured for this server.";
    }
  } else if (targetEmail) {
    const result = await sendModerationEmail({
      to: targetEmail,
      kind: "warning",
      subject: finalSubject,
      heading: `Warning about your game: ${game.title}`,
      paragraphs: emailParagraphs,
      dedupeKey: `${game.id}:${report.id}`,
    });
    emailSent = result.sent;
    emailWarning = result.warning
      ? `Warning saved to notifications. ${result.warning}`
      : null;
  }

  const { error: logError } = await supabase.from("moderation_actions").insert({
    moderator_id: user.id,
    game_id: game.id,
    report_id: report.id,
    action: "warn",
    note: message,
    email_sent: emailSent,
  });

  const notice = emailWarning
    ? `${emailWarning} The audit log ${logError ? "could not be saved" : "was saved"}.`
    : logError
      ? "Warning delivered by email and notifications, but the audit log could not be saved."
      : "Warning delivered to the developer's account email and in-app notifications.";

  return Response.json({
    ok: true,
    emailSent,
    notificationSent: true,
    warning: notice,
  });
}
