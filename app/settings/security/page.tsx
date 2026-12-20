"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { confirmDialog } from "@/components/confirm-dialog";
import {
  Check,
  Copy,
  KeyRound,
  Loader,
  LogOut,
  Monitor,
  ShieldBan,
  ShieldCheck,
  Smartphone,
  Trash2,
} from "lucide-react";
import { useAuth } from "@/components/auth-modal";
import { useToast } from "@/components/toast";
import { SettingsShell } from "@/components/settings/settings-shell";
import { listTotpFactors, type TotpFactor } from "@/lib/mfa";
import { supabase } from "@/lib/supabase/client";

type ActiveSession = {
  id: string;
  createdAt: string | null;
  updatedAt: string | null;
  userAgent: string | null;
  ip: string | null;
  isCurrent: boolean;
};

function describeDevice(userAgent: string | null): string {
  if (!userAgent) return "Unknown device";

  const browser = /Edg\//.test(userAgent)
    ? "Edge"
    : /OPR\//.test(userAgent)
      ? "Opera"
      : /Chrome\//.test(userAgent)
        ? "Chrome"
        : /Firefox\//.test(userAgent)
          ? "Firefox"
          : /Safari\//.test(userAgent)
            ? "Safari"
            : "Browser";

  const os = /Android/.test(userAgent)
    ? "Android"
    : /iPhone|iPad|iPod/.test(userAgent)
      ? "iOS"
      : /Windows/.test(userAgent)
        ? "Windows"
        : /Mac OS X/.test(userAgent)
          ? "macOS"
          : /Linux/.test(userAgent)
            ? "Linux"
            : "";

  return os ? `${browser} on ${os}` : browser;
}

function formatSessionTime(value: string | null): string {
  if (!value) return "Unknown";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unknown";

  const diff = Date.now() - date.getTime();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;

  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

function describeMfaError(message: string | undefined): string {
  const text = (message ?? "").toLowerCase();

  if (text.includes("expired")) {
    return "That code expired. Enter the newest code from your authenticator app.";
  }
  if (
    text.includes("invalid") &&
    (text.includes("code") || text.includes("otp") || text.includes("totp"))
  ) {
    return "That code is incorrect. Check your authenticator app and try again.";
  }
  if (text.includes("already") || text.includes("exists")) {
    return "An authenticator is already set up on this account.";
  }
  if (text.includes("too many") || text.includes("rate")) {
    return "Too many attempts. Wait a moment and try again.";
  }
  if (text.includes("challenge")) {
    return "The verification step expired. Try again.";
  }

  return "Two-factor verification failed. Try again.";
}

export default function SecuritySettingsPage() {
  const { user } = useAuth();
  const { showToast } = useToast();
  const router = useRouter();

  const [sessions, setSessions] = useState<ActiveSession[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [sessionsBusy, setSessionsBusy] = useState(false);
  const [dangerBusy, setDangerBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [mfaFactors, setMfaFactors] = useState<TotpFactor[]>([]);
  const [mfaLoading, setMfaLoading] = useState(true);
  const [mfaError, setMfaError] = useState<string | null>(null);
  const [mfaBusy, setMfaBusy] = useState<string | null>(null);
  const [enrollment, setEnrollment] = useState<{
    factorId: string;
    qrCode: string;
    secret: string;
  } | null>(null);
  const [mfaCode, setMfaCode] = useState("");
  const [secretCopied, setSecretCopied] = useState(false);

  const loadSessions = useCallback(async () => {
    setSessionsLoading(true);
    setSessionsError(null);

    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();

      if (!session?.access_token) {
        setSessionsError("Sign in again to see your active sessions.");
        return;
      }

      const response = await fetch("/api/account/sessions", {
        headers: { Authorization: `Bearer ${session.access_token}` },
        cache: "no-store",
      });
      const payload = (await response.json().catch(() => null)) as {
        sessions?: ActiveSession[];
        error?: string;
      } | null;

      if (!response.ok) {
        setSessionsError(payload?.error ?? "Could not load your active sessions.");
        return;
      }

      setSessions(payload?.sessions ?? []);
    } catch {
      setSessionsError("Could not load your active sessions right now.");
    } finally {
      setSessionsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!user) return;
    queueMicrotask(() => {
      void loadSessions();
    });
  }, [user, loadSessions]);

  const loadMfaFactors = useCallback(async () => {
    setMfaLoading(true);
    setMfaError(null);

    try {
      const factors = await listTotpFactors();
      setMfaFactors(factors.filter((factor) => factor.status === "verified"));
    } catch {
      setMfaError("Could not load your two-factor settings right now.");
    } finally {
      setMfaLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!user) return;
    queueMicrotask(() => {
      void loadMfaFactors();
    });
  }, [user, loadMfaFactors]);

  async function signOutOtherDevices() {
    if (
      !await confirmDialog(
        "Sign out of ForgeVyn on all other devices? This device stays signed in.",
      )
    ) {
      return;
    }

    setSessionsBusy(true);
    const { error: signOutError } = await supabase.auth.signOut({ scope: "others" });
    setSessionsBusy(false);

    if (signOutError) {
      setSessionsError("Could not sign out the other devices. Try again.");
      return;
    }

    showToast("Signed out of the other devices.", "success");
    await loadSessions();
  }

  async function startEnrollment() {
    if (mfaBusy) return;

    setMfaBusy("enroll");
    setMfaError(null);

    try {
      // Clean up any half-finished enrollment so a fresh one can start.
      const existing = await listTotpFactors();
      for (const factor of existing) {
        if (factor.status !== "verified") {
          await supabase.auth.mfa.unenroll({ factorId: factor.id });
        }
      }

      const { data, error: enrollError } = await supabase.auth.mfa.enroll({
        factorType: "totp",
        friendlyName: "Authenticator app",
      });

      if (enrollError || !data || data.type !== "totp") {
        setMfaError(describeMfaError(enrollError?.message));
        return;
      }

      setEnrollment({
        factorId: data.id,
        qrCode: data.totp.qr_code,
        secret: data.totp.secret,
      });
      setMfaCode("");
      setSecretCopied(false);
    } catch {
      setMfaError("Could not start two-factor setup. Try again.");
    } finally {
      setMfaBusy(null);
    }
  }

  async function verifyEnrollment() {
    if (!enrollment || mfaBusy) return;

    const code = mfaCode.replace(/\D/g, "").slice(0, 6);
    if (code.length !== 6) {
      setMfaError("Enter the 6-digit code from your authenticator app.");
      return;
    }

    setMfaBusy("verify");
    setMfaError(null);

    try {
      const { data: challenge, error: challengeError } =
        await supabase.auth.mfa.challenge({ factorId: enrollment.factorId });

      if (challengeError || !challenge) {
        setMfaError(describeMfaError(challengeError?.message));
        return;
      }

      const { error: verifyError } = await supabase.auth.mfa.verify({
        factorId: enrollment.factorId,
        challengeId: challenge.id,
        code,
      });

      if (verifyError) {
        setMfaError(describeMfaError(verifyError.message));
        return;
      }

      showToast("Two-factor authentication is on.", "success");
      setEnrollment(null);
      setMfaCode("");
      setSecretCopied(false);
      await loadMfaFactors();
    } catch {
      setMfaError("Could not verify that code. Try again.");
    } finally {
      setMfaBusy(null);
    }
  }

  async function cancelEnrollment() {
    if (!enrollment || mfaBusy) return;

    setMfaBusy("cancel");
    setMfaError(null);

    try {
      await supabase.auth.mfa.unenroll({ factorId: enrollment.factorId });
    } catch {
      // The factor stays unverified; the next attempt cleans it up.
    } finally {
      setEnrollment(null);
      setMfaCode("");
      setSecretCopied(false);
      setMfaBusy(null);
    }
  }

  async function removeFactor(factor: TotpFactor) {
    if (mfaBusy) return;

    const confirmed = await confirmDialog({
      title: "Remove authenticator",
      message:
        "Remove this authenticator app? Without it your account drops back to aal1, so actions that require two-factor will ask for a code again until you set one up.",
      confirmLabel: "Remove",
      tone: "danger",
    });

    if (!confirmed) return;

    setMfaBusy(factor.id);
    setMfaError(null);

    try {
      const { error: unenrollError } = await supabase.auth.mfa.unenroll({
        factorId: factor.id,
      });

      if (unenrollError) {
        setMfaError("Could not remove that authenticator. Try again.");
        return;
      }

      showToast("Authenticator app removed.", "success");
      await loadMfaFactors();
    } catch {
      setMfaError("Could not remove that authenticator. Try again.");
    } finally {
      setMfaBusy(null);
    }
  }

  async function copySecret() {
    if (!enrollment) return;

    try {
      await navigator.clipboard.writeText(enrollment.secret);
      setSecretCopied(true);
      window.setTimeout(() => setSecretCopied(false), 1500);
    } catch {
      setMfaError("Could not copy the setup key. Select it and copy manually.");
    }
  }

  async function signOutEverywhere() {
    if (!await confirmDialog("Sign out of ForgeVyn on every device?")) return;

    setDangerBusy("signout");
    await supabase.auth.signOut({ scope: "global" });
    setDangerBusy(null);
    router.push("/");
  }

  async function deleteAccount() {
    if (
      !await confirmDialog(
        "Delete your ForgeVyn account? Your profile, games, saves and messages will be removed.",
      )
    ) {
      return;
    }

    if (!await confirmDialog("This cannot be undone. Delete permanently?")) return;

    setDangerBusy("delete");
    setError(null);

    const {
      data: { session },
    } = await supabase.auth.getSession();

    const response = await fetch("/api/account/delete", {
      method: "POST",
      headers: session?.access_token
        ? { Authorization: `Bearer ${session.access_token}` }
        : {},
    });

    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as {
        error?: string;
      } | null;
      setDangerBusy(null);
      setError(body?.error ?? "Could not delete your account.");
      return;
    }

    await supabase.auth.signOut();
    router.push("/");
  }

  return (
    <SettingsShell
      title="Security"
      subtitle="Two-factor authentication, active sessions and account protection."
    >
      {error && (
        <p className="mt-4 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
          {error}
        </p>
      )}

      {/* ACTIVE SESSIONS --------------------------------------------------- */}
      <section className="mt-5 rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
              <Monitor className="h-4 w-4 text-accent" />
              Active sessions
            </h2>
            <p className="mt-1 max-w-md text-xs leading-5 text-slate-500">
              Devices signed in to your ForgeVyn account.
            </p>
          </div>

          <button
            type="button"
            onClick={() => void loadSessions()}
            disabled={sessionsLoading}
            className="shrink-0 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:text-accent disabled:opacity-50"
          >
            {sessionsLoading ? "Loading…" : "Refresh"}
          </button>
        </div>

        {sessionsError && (
          <p className="mt-4 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
            {sessionsError}
          </p>
        )}

        {sessionsLoading ? (
          <div className="mt-4 space-y-2">
            {Array.from({ length: 2 }, (_, index) => (
              <div key={index} className="skeleton-shimmer h-14 rounded-xl" />
            ))}
          </div>
        ) : sessions.length === 0 ? (
          <p className="mt-4 text-sm text-slate-500">
            No active sessions were found.
          </p>
        ) : (
          <ul className="mt-4 divide-y divide-white/[0.06]">
            {sessions.map((item) => (
              <li key={item.id} className="flex items-center gap-3 py-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-black/30 text-slate-400">
                  {/Mobi|Android|iPhone|iPad/i.test(item.userAgent ?? "") ? (
                    <Smartphone className="h-4 w-4" />
                  ) : (
                    <Monitor className="h-4 w-4" />
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-sm font-medium text-white">
                      {describeDevice(item.userAgent)}
                    </span>
                    {item.isCurrent && (
                      <span className="rounded-full border border-accent/30 bg-accent/10 px-2 py-0.5 text-[10px] font-semibold text-accent">
                        This device
                      </span>
                    )}
                  </span>
                  <span className="mt-0.5 block truncate text-xs text-slate-500">
                    Last active {formatSessionTime(item.updatedAt ?? item.createdAt)}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}

        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void signOutOtherDevices()}
            disabled={sessionsBusy}
            className="inline-flex h-10 items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3.5 text-sm font-medium text-slate-200 transition-colors hover:text-accent disabled:opacity-50"
          >
            <LogOut className="h-4 w-4" />
            {sessionsBusy ? "Signing out…" : "Sign out other devices"}
          </button>
        </div>
      </section>

      {/* TWO-FACTOR AUTHENTICATION ---------------------------------------- */}
      <section
        id="security"
        className="mt-4 scroll-mt-24 rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5"
      >
        <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
          <ShieldCheck className="h-4 w-4 text-accent" />
          Security
        </h2>
        <p className="mt-1 text-xs text-slate-500">
          Two-factor authentication and account protection.
        </p>

        <div className="mt-4 rounded-xl border border-white/[0.06] bg-black/20 p-4">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-white">
            <KeyRound className="h-4 w-4 text-accent" />
            Two-factor authentication
          </h3>
          <p className="mt-1 max-w-md text-xs leading-5 text-slate-500">
            Add an authenticator app (TOTP). Required for moderators and
            developers; optional for everyone else.
          </p>

          {mfaError && (
            <p className="mt-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
              {mfaError}
            </p>
          )}

          {mfaLoading ? (
            <div className="mt-4 flex items-center gap-2 text-xs text-slate-500">
              <Loader className="h-4 w-4 animate-spin text-accent" />
              Loading your authenticators…
            </div>
          ) : mfaFactors.length === 0 ? (
            <p className="mt-4 text-sm text-slate-500">
              No authenticator is set up yet.
            </p>
          ) : (
            <ul className="mt-4 divide-y divide-white/[0.06]">
              {mfaFactors.map((factor) => (
                <li
                  key={factor.id}
                  className="flex flex-wrap items-center gap-3 py-3"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-black/30 text-slate-400">
                    <Smartphone className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-white">
                      {factor.friendlyName ?? "Authenticator app"}
                    </span>
                    <span className="mt-0.5 inline-flex rounded-full border border-accent/30 bg-accent/10 px-2 py-0.5 text-[10px] font-semibold text-accent">
                      {factor.status === "verified" ? "Verified" : factor.status}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => void removeFactor(factor)}
                    disabled={mfaBusy !== null}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-rose-400/25 bg-rose-500/10 px-3 text-xs font-medium text-rose-200 transition-colors hover:bg-rose-500/20 disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    {mfaBusy === factor.id ? "Removing…" : "Remove"}
                  </button>
                </li>
              ))}
            </ul>
          )}

          {mfaFactors.length > 0 && !mfaLoading && (
            <p className="mt-3 text-xs leading-5 text-slate-500">
              Removing your authenticator ends your aal2 session, so protected
              actions will ask for a code again.
            </p>
          )}

          {!enrollment && !mfaLoading && mfaFactors.length === 0 && (
            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void startEnrollment()}
                disabled={mfaBusy !== null}
                className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-accent px-4 text-sm font-semibold text-[#04120a] transition hover:brightness-110 disabled:opacity-50 sm:w-auto"
              >
                <ShieldCheck className="h-4 w-4" />
                {mfaBusy === "enroll" ? "Starting…" : "Enable two-factor"}
              </button>
            </div>
          )}

          {enrollment && (
            <div className="mt-4 rounded-xl border border-white/[0.06] bg-black/20 p-4">
              <p className="text-xs leading-5 text-slate-400">
                Scan this QR code with your authenticator app, then enter the
                6-digit code it shows.
              </p>

              <div className="mt-3">
                {enrollment.qrCode.trim().startsWith("<svg") ? (
                  <div
                    className="mx-auto h-40 w-40 rounded-xl bg-white p-2 [&_svg]:h-full [&_svg]:w-full"
                    dangerouslySetInnerHTML={{ __html: enrollment.qrCode }}
                  />
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={enrollment.qrCode}
                    alt="Authenticator setup QR code"
                    className="mx-auto h-40 w-40 rounded-xl bg-white p-2"
                  />
                )}
              </div>

              <p className="mt-3 text-xs text-slate-500">
                Can&apos;t scan it? Enter this setup key instead:
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <code className="min-w-0 flex-1 select-all break-all rounded-xl border border-white/[0.08] bg-black/30 px-3 py-2 font-mono text-xs tracking-wider text-slate-200">
                  {enrollment.secret}
                </code>
                <button
                  type="button"
                  onClick={() => void copySecret()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 text-xs font-medium text-slate-200 transition-colors hover:text-accent"
                >
                  {secretCopied ? (
                    <Check className="h-3.5 w-3.5 text-accent" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  {secretCopied ? "Copied" : "Copy"}
                </button>
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-2">
                <input
                  value={mfaCode}
                  onChange={(event) =>
                    setMfaCode(
                      event.target.value.replace(/\D/g, "").slice(0, 6),
                    )
                  }
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  placeholder="123456"
                  aria-label="6-digit code"
                  className="h-11 w-full rounded-xl border border-white/[0.08] bg-black/30 px-3 text-center font-mono text-lg tracking-[0.4em] text-white placeholder:text-slate-600 focus:border-accent/50 focus:outline-none focus:ring-2 focus:ring-accent/30 sm:w-40"
                />
                <button
                  type="button"
                  onClick={() => void verifyEnrollment()}
                  disabled={mfaBusy !== null || mfaCode.length !== 6}
                  className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-accent px-4 text-sm font-semibold text-[#04120a] transition hover:brightness-110 disabled:opacity-50 sm:w-auto"
                >
                  {mfaBusy === "verify" ? (
                    <Loader className="h-4 w-4 animate-spin" />
                  ) : (
                    <Check className="h-4 w-4" />
                  )}
                  {mfaBusy === "verify" ? "Verifying…" : "Verify"}
                </button>
                <button
                  type="button"
                  onClick={() => void cancelEnrollment()}
                  disabled={mfaBusy !== null}
                  className="inline-flex h-11 w-full items-center justify-center rounded-xl border border-white/10 bg-white/5 px-4 text-sm font-medium text-slate-200 transition-colors hover:text-accent disabled:opacity-50 sm:w-auto"
                >
                  {mfaBusy === "cancel" ? "Cancelling…" : "Cancel"}
                </button>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* DANGER ZONE ------------------------------------------------------- */}
      <section className="mt-4 rounded-2xl border border-rose-500/20 bg-rose-500/[0.04] p-5">
        <h2 className="text-sm font-semibold text-white">Security</h2>
        <p className="mt-1 text-xs text-slate-500">
          Sign out everywhere, or permanently delete your account and content.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void signOutEverywhere()}
            disabled={dangerBusy !== null}
            className="inline-flex h-10 items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3.5 text-sm font-medium text-slate-200 transition-colors hover:text-accent disabled:opacity-50"
          >
            <LogOut className="h-4 w-4" />
            {dangerBusy === "signout" ? "Signing out…" : "Sign out everywhere"}
          </button>
          <button
            type="button"
            onClick={() => void deleteAccount()}
            disabled={dangerBusy !== null}
            className="inline-flex h-10 items-center gap-2 rounded-xl border border-rose-400/25 bg-rose-500/10 px-3.5 text-sm font-medium text-rose-200 transition-colors hover:bg-rose-500/20 disabled:opacity-50"
          >
            <ShieldBan className="h-4 w-4" />
            {dangerBusy === "delete" ? "Deleting…" : "Delete account"}
          </button>
        </div>
      </section>
    </SettingsShell>
  );
}
