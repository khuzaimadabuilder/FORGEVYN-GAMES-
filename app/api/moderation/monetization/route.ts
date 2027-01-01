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
  payoutId?: unknown;
  note?: unknown;
  amount?: unknown;
  taxJurisdiction?: unknown;
  taxRate?: unknown;
  taxWithheldAmount?: unknown;
  feeAmount?: unknown;
  externalTxRef?: unknown;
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

  return { user, supabase, token };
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

  // Separate queries by ID avoid PostgREST's ambiguous developer_profiles ->
  // profiles embed (multiple FKs + auth.users path).
  const { data: devProfile, error: devError } = await admin
    .from("developer_profiles")
    .select("id, monetization_status")
    .eq("id", devId)
    .maybeSingle();

  if (devError || !devProfile) {
    return Response.json({ error: "Developer not found." }, { status: 404 });
  }

  const { data: profile, error: profileError } = await admin
    .from("profiles")
    .select("id, username, balance")
    .eq("id", devId)
    .maybeSingle();

  if (profileError || !profile) {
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
      action === "approve"
        ? "approved"
        : action === "reject"
          ? "rejected"
          : "unmonetized";

    // Prefer the AAL2-guarded security-definer RPCs when an application exists.
    const { data: openApp } = await admin
      .from("monetization_applications")
      .select("id")
      .eq("creator_id", devId)
      .in("status", ["pending", "under_review"])
      .maybeSingle();

    let rpcError: { message: string } | null = null;

    if (openApp && (action === "approve" || action === "reject")) {
      const { error } = await auth.supabase.rpc("review_monetization_application", {
        p_application_id: (openApp as { id: string }).id,
        p_decision: action === "approve" ? "approved" : "rejected",
        p_review_note: note,
      });
      rpcError = error;
    } else if (action === "unmonetize") {
      const reason = note || "Monetization access revoked by moderation.";
      const { error } = await auth.supabase.rpc("unmonetize_developer", {
        p_creator_id: devId,
        p_reason: reason,
      });
      rpcError = error;
    }

    if (rpcError && !/does not exist|could not find the function/i.test(rpcError.message)) {
      return Response.json({ error: rpcError.message }, { status: 400 });
    }

    if (rpcError || !openApp) {
      // Fallback for pre-migration schemas: service-role write only after
      // moderator + AAL2 verification on this server route.
      const { error: updateError } = await admin
        .from("developer_profiles")
        .update({
          monetization_status: nextStatus,
          is_monetized: action === "approve",
        })
        .eq("id", devId);

      if (updateError) {
        return Response.json({ error: updateError.message }, { status: 500 });
      }
    }

    const title =
      action === "approve"
        ? "Monetization approved"
        : action === "unmonetize"
          ? "Monetization access removed"
          : "Monetization request update";

    const bodyText =
      action === "approve"
        ? "Your ForgeVyn developer account is approved for monetization. The 35/65 split is calculated pre-tax; taxes are handled at payout time, not pre-split from the ad pool. Read https://forgevyn.com/terms"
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
    const taxRate =
      body?.taxRate === undefined || body?.taxRate === null || body?.taxRate === ""
        ? 0
        : Number(body.taxRate);
    const taxWithheldAmount =
      body?.taxWithheldAmount === undefined ||
      body?.taxWithheldAmount === null ||
      body?.taxWithheldAmount === ""
        ? null
        : Number(body.taxWithheldAmount);
    const feeAmount =
      body?.feeAmount === undefined || body?.feeAmount === null || body?.feeAmount === ""
        ? 0
        : Number(body.feeAmount);
    const taxJurisdiction = text(body?.taxJurisdiction, 40);
    const externalTxRef = text(body?.externalTxRef, 200);
    const payoutId = typeof body?.payoutId === "string" ? body.payoutId : "";

    if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 1) {
      return Response.json({ error: "Tax rate must be between 0 and 1." }, { status: 400 });
    }
    if (!Number.isFinite(feeAmount) || feeAmount < 0) {
      return Response.json({ error: "Fee must be 0 or more." }, { status: 400 });
    }

    // Settle an existing developer-requested payout through the AAL2 RPC so
    // taxes are withheld at payout time and rejected payouts refund balance.
    if (UUID_RE.test(payoutId)) {
      const { error: settleError } = await auth.supabase.rpc("manage_payout_status", {
        p_payout_id: payoutId,
        p_new_status: "paid",
        p_tax_jurisdiction: taxJurisdiction || null,
        p_tax_rate: taxRate,
        p_tax_withheld_amount: taxWithheldAmount,
        p_fee_amount: feeAmount,
        p_external_tx_ref: externalTxRef || null,
        p_reason: note,
      });

      if (settleError) {
        return Response.json({ error: settleError.message }, { status: 400 });
      }

      if (receipts.length > 0) {
        await admin
          .from("payouts")
          .update({
            receipt_bucket: "payout-receipts",
            receipt_storage_path: receipts[0],
          })
          .eq("id", payoutId);
      }

      await notifyDev(
        admin,
        devId,
        "Payout settled",
        `Your payout was recorded. Taxes withheld at payout: $${Number(taxWithheldAmount ?? 0).toFixed(2)}. Final amounts are subject to review.`,
        { action: "log_payout", devId, payoutId },
      );

      return Response.json({ ok: true });
    }

    // Otherwise log a manual owner-initiated payout (pre-tax amount, no balance
    // deduction; balance is locked/deducted by request_payout_v2 + manage_payout_status).
    const amount = Number(body?.amount);
    if (!Number.isFinite(amount) || amount <= 0 || amount > balance) {
      return Response.json(
        { error: `Enter a payout amount above $0 and no more than the current balance ($${balance.toFixed(2)}).` },
        { status: 400 },
      );
    }

    const rounded = Math.floor(amount * 100) / 100;
    const computedTax =
      taxWithheldAmount !== null && Number.isFinite(taxWithheldAmount)
        ? Math.round(taxWithheldAmount * 100) / 100
        : Math.round(rounded * taxRate * 100) / 100;
    const fee = Math.round(feeAmount * 100) / 100;

    if (computedTax < 0 || fee < 0 || computedTax + fee > rounded) {
      return Response.json(
        { error: "Tax withheld and fees cannot exceed the payout amount." },
        { status: 400 },
      );
    }

    const net = Math.round((rounded - computedTax - fee) * 100) / 100;

    const { error: payoutError } = await admin.from("payouts").insert({
      creator_id: devId,
      amount: rounded,
      gross_amount: rounded,
      currency: "USD",
      status: "paid",
      tax_jurisdiction: taxJurisdiction,
      tax_rate: taxRate,
      tax_withheld_amount: computedTax,
      fee_amount: fee,
      net_paid_amount: net,
      external_tx_ref: externalTxRef,
      receipt_bucket: "payout-receipts",
      receipt_storage_path: receipts[0] ?? null,
      rejection_reason: note || null,
      paid_by: auth.user.id,
      paid_at: new Date().toISOString(),
    });

    if (payoutError) {
      return Response.json({ error: payoutError.message }, { status: 500 });
    }

    await appendMonetizationEvent(admin, {
      moderatorId: auth.user.id,
      devId,
      tag: "payout",
      payload: { amount: rounded, taxWithheld: computedTax, net, note, receipts },
    });

    await notifyDev(
      admin,
      devId,
      "Payout recorded",
      `A payout of $${rounded.toFixed(2)} was recorded with $${computedTax.toFixed(2)} tax withheld at payout. Final amounts are subject to review.`,
      { action: "log_payout", devId },
    );

    return Response.json({
      ok: true,
      warning: "Manual payout logged (no balance deduction). Creator-requested payouts lock balance via request_payout_v2.",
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
