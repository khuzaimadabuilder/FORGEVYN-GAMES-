import { createClient } from "@supabase/supabase-js";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { needsAssuranceStepUp } from "@/lib/auth-aal";
import {
  appendMonetizationEvent,
  readMonetizationState,
  receiptBelongsToDev,
  type MonetizationEventTag,
} from "@/lib/moderation/monetization";
import {
  monetizationApprovedParagraphs,
  monetizationUnmonetizedParagraphs,
  sendModerationEmail,
} from "@/lib/email/moderation";

/**
 * GET /api/moderation/monetization
 * POST /api/moderation/monetization
 *
 * Moderator-only monetization review, payout logging and dev-mod thread.
 * All status / payout writes happen here with the service-role client; the
 * browser never writes developer_profiles, profiles.balance or payouts.
 */

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Body = {
  action?: unknown;
  devId?: unknown;
  note?: unknown;
  amount?: unknown;
  receipts?: unknown;
};

const ACTIONS = new Set(["approve", "reject", "unmonetize", "log_payout", "reply"]);

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

async function verifyModerator(request: Request) {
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
    return { error: Response.json({ error: "Sign in to moderate." }, { status: 401 }) };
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
    return { error: Response.json({ error: "Sign in again to moderate." }, { status: 401 }) };
  }

  const { data: isModerator, error: modError } = await supabase.rpc("is_moderator");
  if (modError || !isModerator) {
    return { error: Response.json({ error: "Only moderators can do that." }, { status: 403 }) };
  }

  if (needsAssuranceStepUp(token)) {
    return {
      error: Response.json(
        { error: "Two-factor verification is required for moderator actions." },
        { status: 403 },
      ),
    };
  }

  return { user };
}

async function notifyDev(
  admin: ReturnType<typeof getAdminSupabase>,
  devId: string,
  title: string,
  body: string,
  data: Record<string, unknown>,
) {
  await admin.rpc("create_moderation_notification", {
    p_user_id: devId,
    p_title: title,
    p_body: body,
    p_data: data,
  });
}

export async function GET(request: Request) {
  const auth = await verifyModerator(request);
  if ("error" in auth) return auth.error;

  try {
    const state = await readMonetizationState(getAdminSupabase());
    return Response.json({ ok: true, ...state });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Could not load monetization data." },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  const auth = await verifyModerator(request);
  if ("error" in auth) return auth.error;

  const body = (await request.json().catch(() => null)) as Body | null;
  const action = typeof body?.action === "string" ? body.action : "";
  const devId = typeof body?.devId === "string" ? body.devId : "";
  const note = text(body?.note, 2000);
  const rawReceipts = Array.isArray(body?.receipts) ? body.receipts : [];
  const receipts = rawReceipts
    .filter((item): item is string => typeof item === "string" && item.length < 300)
    .slice(0, 10);

  if (!ACTIONS.has(action) || !UUID_RE.test(devId)) {
    return Response.json({ error: "Choose a developer and a valid action." }, { status: 400 });
  }

  const admin = getAdminSupabase();

  const { data: devProfile, error: devError } = await admin
    .from("developer_profiles")
    .select("id, monetization_status, profiles!inner(id, username, balance)")
    .eq("id", devId)
    .maybeSingle();

  if (devError || !devProfile) {
    return Response.json({ error: "Developer not found." }, { status: 404 });
  }

  const rawProfile = devProfile.profiles as unknown as
    | { id: string; username: string; balance: number | string }
    | Array<{ id: string; username: string; balance: number | string }>;
  const profile = Array.isArray(rawProfile) ? rawProfile[0] : rawProfile;
  if (!profile) {
    return Response.json({ error: "Developer profile not found." }, { status: 404 });
  }
  const balance = Number(profile.balance ?? 0);

  if (receipts.length > 0) {
    for (const path of receipts) {
      if (!(await receiptBelongsToDev(admin, devId, path))) {
        return Response.json(
          { error: "A receipt does not belong to this developer." },
          { status: 400 },
        );
      }
    }
  }

  let emailSent = false;
  let emailWarning: string | null = null;

  if (action === "approve" || action === "unmonetize" || action === "reject") {
    const nextStatus =
      action === "approve" ? "approved" : action === "reject" ? "rejected" : "pending";

    // Service role bypasses protect_developer_storage() so only this route can
    // change monetization status after verifying moderator + MFA.
    const { error: updateError } = await admin
      .from("developer_profiles")
      .update({ monetization_status: nextStatus })
      .eq("id", devId);

    if (updateError) {
      return Response.json({ error: updateError.message }, { status: 500 });
    }

    const title =
      action === "approve"
        ? "Monetization approved"
        : action === "unmonetize"
          ? "Monetization access removed"
          : "Monetization request update";

    const bodyText =
      action === "approve"
        ? "Your ForgeVyn developer account is approved for monetization. Taxes will be applied later and payouts are subject to review. Read https://forgevyn.com/terms"
        : action === "unmonetize"
          ? "Your ForgeVyn monetization access has been removed. See https://forgevyn.com/terms for payout review rules."
          : note || "Your monetization request was reviewed.";

    await notifyDev(admin, devId, title, bodyText, { action, devId });

    if (action === "approve" || action === "unmonetize") {
      const { data: authUser } = await admin.auth.admin.getUserById(devId);
      const email = authUser.user?.email ?? "";
      const { data: prefs } = await admin
        .from("profiles")
        .select("email_moderation_notices")
        .eq("id", devId)
        .maybeSingle();

      if (email && prefs?.email_moderation_notices !== false) {
        const result = await sendModerationEmail({
          to: email,
          kind: action === "approve" ? "monetization_approved" : "monetization_unmonetized",
          subject:
            action === "approve"
              ? "ForgeVyn: you're approved for monetization"
              : "ForgeVyn: monetization access updated",
          heading: title,
          paragraphs:
            action === "approve"
              ? monetizationApprovedParagraphs(profile.username)
              : monetizationUnmonetizedParagraphs(profile.username),
          dedupeKey: `${action}:${devId}`,
        });
        emailSent = result.sent;
        emailWarning = result.warning ?? null;
      }
    }

    await appendMonetizationEvent(admin, {
      moderatorId: auth.user.id,
      devId,
      tag: (action === "approve" ? "approved" : action === "unmonetize" ? "unmonetized" : "rejected") as MonetizationEventTag,
      payload: { note, emailSent, status: nextStatus },
    });

    return Response.json({ ok: true, emailSent, warning: emailWarning });
  }

  if (action === "log_payout") {
    const amount = Number(body?.amount);
    if (!Number.isFinite(amount) || amount <= 0 || amount > balance) {
      return Response.json(
        { error: `Enter a payout amount above $0 and no more than the current balance ($${balance.toFixed(2)}).` },
        { status: 400 },
      );
    }

    const rounded = Math.floor(amount * 100) / 100;

    // Balance deduction is intentionally NOT done here: that requires the
    // atomic record_manual_payout() RPC from Antigravity. This row is the
    // server-authored payout record for manual bank transfer tracking.
    const { error: payoutError } = await admin.from("payouts").insert({
      creator_id: devId,
      amount: rounded,
      status: "paid",
    });

    if (payoutError) {
      return Response.json({ error: payoutError.message }, { status: 500 });
    }

    await appendMonetizationEvent(admin, {
      moderatorId: auth.user.id,
      devId,
      tag: "payout",
      payload: { amount: rounded, note, receipts },
    });

    await notifyDev(
      admin,
      devId,
      "Payout recorded",
      `A payout of $${rounded.toFixed(2)} was recorded. Taxes will be applied later and final amounts are subject to review.`,
      { action: "log_payout", devId },
    );

    return Response.json({
      ok: true,
      warning: "Payout logged. Deducting the balance requires the backend record_manual_payout() RPC.",
    });
  }

  // reply
  if (!note) {
    return Response.json({ error: "Write a message before sending." }, { status: 400 });
  }

  await appendMonetizationEvent(admin, {
    moderatorId: auth.user.id,
    devId,
    tag: "thread",
    payload: {
      authorId: auth.user.id,
      authorRole: "mod",
      text: note,
      receipts,
    },
  });

  await notifyDev(admin, devId, "New message from moderation", note.slice(0, 300), {
    action: "reply",
    devId,
  });

  return Response.json({ ok: true });
}
