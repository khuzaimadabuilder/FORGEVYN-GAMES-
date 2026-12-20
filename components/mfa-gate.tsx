"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { Loader, ShieldAlert, ShieldCheck } from "lucide-react";
import { MfaVerify } from "@/components/mfa-verify";
import { getMfaState, hasVerifiedTotpFactor } from "@/lib/mfa";

type GateState = "loading" | "ok" | "enroll" | "verify";

/**
 * Blocks a privileged area (/moderation, /studio) until the account has a
 * verified TOTP factor and an aal2 session. Normal users are never wrapped in
 * this gate, so optional MFA stays optional for them.
 */
export function MfaGate({
  children,
  area,
}: {
  children: ReactNode;
  area: "moderation" | "studio";
}) {
  const [state, setState] = useState<GateState>("loading");

  useEffect(() => {
    let cancelled = false;

    queueMicrotask(async () => {
      const [hasFactor, mfa] = await Promise.all([
        hasVerifiedTotpFactor(),
        getMfaState(),
      ]);

      if (cancelled) return;

      if (!hasFactor) setState("enroll");
      else if (mfa.needsCode) setState("verify");
      else setState("ok");
    });

    return () => {
      cancelled = true;
    };
  }, []);

  if (state === "loading") {
    return (
      <div className="flex flex-1 items-center justify-center py-24">
        <Loader className="h-6 w-6 animate-spin text-accent" />
      </div>
    );
  }

  if (state === "enroll") {
    return (
      <div className="mx-auto mt-10 w-full max-w-md rounded-3xl border border-amber-400/25 bg-amber-400/[0.06] p-6 text-center">
        <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-amber-400/30 bg-amber-400/10 text-amber-300">
          <ShieldAlert className="h-6 w-6" />
        </span>
        <h2 className="mt-4 text-lg font-semibold text-white">Protect your account</h2>
        <p className="mt-2 text-sm leading-6 text-slate-400">
          {area === "moderation"
            ? "Moderators must enable two-factor authentication before using the moderation inbox."
            : "Developers must enable two-factor authentication before using the Studio."}{" "}
          Add an authenticator app in Settings → Security.
        </p>
        <Link
          href="/settings/security"
          className="mt-5 inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-accent px-5 text-sm font-semibold text-[#04120a] transition hover:brightness-110"
        >
          <ShieldCheck className="h-4 w-4" />
          Open security settings
        </Link>
      </div>
    );
  }

  if (state === "verify") {
    return (
      <div className="mx-auto mt-10 w-full max-w-md">
        <MfaVerify
          onVerified={() => setState("ok")}
          heading="Confirm it's you"
          description="Your account has two-factor authentication. Enter your code to continue."
        />
      </div>
    );
  }

  return <>{children}</>;
}
