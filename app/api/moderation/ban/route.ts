import { createClient } from "@supabase/supabase-js";
import { needsAssuranceStepUp } from "@/lib/auth-aal";
import { sendModerationEmail } from "@/lib/email/moderation";

/**
 * POST /api/moderation/ban
 *
 * Bans a reported game and notifies its developer in the same flow:
 *   1. Ban the game and resolve open reports.
 *   2. Create an in-app notification through a moderator-only RPC.
 *   3. Email the developer's account email through Resend (best effort).
 *   4. Record the audit action with email_sent.
 *
 * The caller's Supabase access token is verified server-side and
 * public.is_moderator() is checked before anything is changed or sent.
 */

type BanBody = {
  gameId?: unknown;
  reportId?: unknown;
  reason?: unknown;
};

type BanGame = {
  id: string;
  title: string;
  creator_id: string;
  is_banned: boolean;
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
    return "Moderation isn't set up yet. Run supabase/moderation.sql and supabase/notifications.sql in the Supabase SQL editor.";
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
      { error: "Sign in again to ban a game." },
      { status: 401 },
    );
  }

  const body = (await request.json().catch(() => null)) as BanBody | null;

  if (!body) {
    return Response.json({ error: "Invalid request." }, { status: 400 });
  }

  const gameId = typeof body.gameId === "string" ? body.gameId : "";
  const reportId = typeof body.reportId === "string" ? body.reportId : "";
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";

  if (!gameId || !reportId) {
    return Response.json(
      { error: "Choose a reported game first." },
      { status: 400 },
    );
  }

  if (!reason) {
    return Response.json(
      { error: "Add a reason for the ban." },
      { status: 400 },
    );
  }

  if (reason.length > 1000) {
    return Response.json(
      { error: "The ban reason must be 1000 characters or fewer." },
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

  const { data: moderator, error: moderatorError } = await supabase.rpc(
    "is_moderator",
  );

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

  const game = gameData as BanGame | null;

  if (!game) {
    return Response.json({ error: "Game not found." }, { status: 404 });
  }

  const { data: reportData, error: reportError } = await supabase
    .from("game_reports")
    .select("id, game_id")
    .eq("id", reportId)
    .maybeSingle();

  if (reportError) {
    return Response.json(
      { error: "Could not load that report. Please try again." },
      { status: 500 },
    );
  }

  if (!reportData) {
    return Response.json({ error: "Report not found." }, { status: 404 });
  }

  if ((reportData as { game_id: string }).game_id !== game.id) {
    return Response.json(
      { error: "That report does not belong to this game." },
      { status: 400 },
    );
  }

  const { error: banUpdateError } = await supabase
    .from("games")
    .update({
      is_banned: true,
      banned_at: new Date().toISOString(),
      banned_reason: reason,
    })
    .eq("id", game.id);

  if (banUpdateError) {
    return Response.json(
      { error: "The game could not be banned. Please try again." },
      { status: 500 },
    );
  }

  const { error: resolveError } = await supabase
    .from("game_reports")
    .update({ status: "resolved" })
    .eq("game_id", game.id)
    .in("status", ["open", "reviewing"]);

  const { data: creatorData } = await supabase
    .from("profiles")
    .select("username")
    .eq("id", game.creator_id)
    .maybeSingle();

  const creatorUsername =
    (creatorData as ProfileRow | null)?.username ?? "developer";

  const notificationTitle = `Game banned: ${game.title}`.slice(0, 160);
  const notificationBody = [
    `Your game "${game.title}" was banned from the public feed.`,
    "",
    `Reason: ${reason}`,
    "",
    "While banned, it cannot be updated, republished, re-uploaded, unpublished or deleted.",
    "If you believe this was a mistake, contact ForgeVyn support.",
  ]
    .join("\n")
    .slice(0, 1000);

  const { error: notificationError } = await supabase.rpc(
    "create_moderation_notification",
    {
      p_user_id: game.creator_id,
      p_title: notificationTitle,
      p_body: notificationBody,
      p_data: {
        gameId: game.id,
        reportId,
        action: "ban",
        reason,
      },
    },
  );

  const notificationSent = !notificationError;

  const subject = `ForgeVyn moderation: ${game.title} was banned`.slice(0, 160);
  const emailParagraphs = [
    `Hi @${creatorUsername},`,
    `Your game "${game.title}" was banned from the ForgeVyn public feed.`,
    `Reason: ${reason}`,
    "While banned, the game cannot be updated, republished, re-uploaded, unpublished or deleted.",
    "If you believe this was a mistake, contact ForgeVyn support.",
  ];

  let emailSent = false;
  let targetEmail: string | null = null;
  let emailOptedOut = false;

  if (resendKey && fromEmail) {
    // Respect the recipient's email preference before touching Resend.
    const { data: recipient } = await supabase
      .from("profiles")
      .select("email_ban_notices")
      .eq("id", game.creator_id)
      .maybeSingle();

    emailOptedOut = recipient?.email_ban_notices === false;

    if (!emailOptedOut) {
      const { data: emailData } = await supabase.rpc(
        "get_moderator_target_email",
        { target_user_id: game.creator_id },
      );

      if (typeof emailData === "string") targetEmail = emailData;
    }
  }

  let emailWarning: string | null = null;

  if (!notificationSent) {
    emailWarning =
      setupMessage(notificationError) ??
      "Game banned, but the in-app notification could not be saved.";
  }

  if (emailOptedOut) {
    // The developer turned ban emails off in Settings → Messaging.
  } else if (!resendKey || !fromEmail || !targetEmail) {
    if (!emailWarning) {
      emailWarning = "Game banned and notified in-app. Email is not configured.";
    }
  } else if (targetEmail) {
    const result = await sendModerationEmail({
      to: targetEmail,
      kind: "ban",
      subject,
      heading: "Your game was banned",
      paragraphs: emailParagraphs,
      dedupeKey: `${game.id}:${reportId}`,
    });
    emailSent = result.sent;
    emailWarning = result.warning ?? null;
  }

  const { error: logError } = await supabase.from("moderation_actions").insert({
    moderator_id: user.id,
    game_id: game.id,
    report_id: reportId,
    action: "ban",
    note: reason,
    email_sent: emailSent,
  });

  const issues = [emailWarning];
  if (resolveError) issues.push("Open reports could not be resolved.");
  if (logError) issues.push("The audit log could not be saved.");

  const notice = issues.filter(Boolean).join(" ")
    ? `${issues.filter(Boolean).join(" ")}`
    : "Game banned. The developer received an in-app notification and account email.";

  return Response.json({
    ok: true,
    emailSent,
    notificationSent,
    warning: notice,
  });
}
