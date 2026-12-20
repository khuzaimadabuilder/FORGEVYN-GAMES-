"use client";

import { supabase } from "@/lib/supabase/client";

/**
 * Shared Supabase MFA helpers (TOTP).
 *
 * - getMfaState() reports current/next assurance levels.
 * - hasVerifiedTotpFactor() checks for an enrolled authenticator.
 * - verifyTotpCode() runs challenge + verify for the verified factor.
 */

export type MfaState = {
  currentLevel: string | null;
  nextLevel: string | null;
  needsCode: boolean;
};

export type TotpFactor = {
  id: string;
  friendlyName: string | null;
  status: string;
};

function friendlyMfaError(message: string): string {
  const text = message.toLowerCase();

  if (text.includes("invalid") && (text.includes("code") || text.includes("otp"))) {
    return "That code is incorrect. Check your authenticator app and try again.";
  }
  if (text.includes("expired")) {
    return "That code expired. Enter the newest code from your authenticator app.";
  }
  if (text.includes("already") || text.includes("exists")) {
    return "An authenticator is already set up on this account.";
  }
  if (text.includes("challenge")) {
    return "The verification step expired. Try again.";
  }

  return "Two-factor verification failed. Try again.";
}

export async function getMfaState(): Promise<MfaState> {
  try {
    const { data, error } =
      await supabase.auth.mfa.getAuthenticatorAssuranceLevel();

    if (error || !data) {
      return { currentLevel: null, nextLevel: null, needsCode: false };
    }

    const needsCode =
      data.nextLevel === "aal2" && data.currentLevel !== "aal2";

    return {
      currentLevel: data.currentLevel ?? null,
      nextLevel: data.nextLevel ?? null,
      needsCode,
    };
  } catch {
    return { currentLevel: null, nextLevel: null, needsCode: false };
  }
}

export async function listTotpFactors(): Promise<TotpFactor[]> {
  try {
    const { data, error } = await supabase.auth.mfa.listFactors();
    if (error || !data) return [];

    return (data.totp ?? []).map((factor) => ({
      id: factor.id,
      friendlyName: factor.friendly_name ?? null,
      status: factor.status,
    }));
  } catch {
    return [];
  }
}

export async function hasVerifiedTotpFactor(): Promise<boolean> {
  const factors = await listTotpFactors();
  return factors.some((factor) => factor.status === "verified");
}

export async function verifyTotpCode(code: string): Promise<string | null> {
  const clean = code.replace(/\D/g, "").slice(0, 6);
  if (clean.length !== 6) return "Enter the 6-digit code from your authenticator app.";

  try {
    const factors = await listTotpFactors();
    const factor = factors.find((item) => item.status === "verified");

    if (!factor) {
      return "No authenticator is set up on this account yet.";
    }

    const { data: challenge, error: challengeError } =
      await supabase.auth.mfa.challenge({ factorId: factor.id });

    if (challengeError || !challenge) {
      return friendlyMfaError(challengeError?.message ?? "");
    }

    const { error: verifyError } = await supabase.auth.mfa.verify({
      factorId: factor.id,
      challengeId: challenge.id,
      code: clean,
    });

    if (verifyError) return friendlyMfaError(verifyError.message);
    return null;
  } catch {
    return "Two-factor verification failed. Try again.";
  }
}
