"use client";
import { confirmDialog } from "@/components/confirm-dialog";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  Check,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Loader,
  LogOut,
  Lock,
  MessageCircle,
  Monitor,
  Search,
  ShieldBan,
  ShieldCheck,
  Smartphone,
  Trash2,
  Unlock,
  UserRound,
} from "lucide-react";
import { useAuth } from "@/components/auth-modal";
import { useToast } from "@/components/toast";
import { listTotpFactors, type TotpFactor } from "@/lib/mfa";
import { supabase } from "@/lib/supabase/client";
import {
  getProfileById,
  listBlockedUsers,
  setAccountPrivacy,
  setMessageRequests,
  setReadReceipts,
  unblockUser,
  type BlockedProfile,
  type ProfileRow,
} from "@/lib/social/client";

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

const SETTINGS_SECTIONS = [
  {
    id: "account",
    label: "Account",
    keywords: ["account", "profile", "email", "sign out", "messages", "username"],
  },
  {
    id: "privacy",
    label: "Privacy",
    keywords: ["privacy", "private", "public", "account privacy"],
  },
  {
    id: "messaging",
    label: "Messaging",
    keywords: [
      "messaging",
      "message requests",
      "read receipts",
      "seen",
      "chat",
      "dm",
      "direct messages",
    ],
  },
  {
    id: "security",
    label: "Security",
    keywords: [
      "security",
      "two-factor",
      "2fa",
      "mfa",
      "authenticator",
      "totp",
      "password",
      "sessions",
      "devices",
      "sign out everywhere",
      "delete account",
      "login",
    ],
  },
  {
    id: "blocked",
    label: "Blocked users",
    keywords: ["blocked", "block", "unblock", "users"],
  },
  {
    id: "help",
    label: "Help & legal",
    keywords: [
      "help",
      "legal",
      "support",
      "terms",
      "privacy policy",
      "content policy",
      "rules",
    ],
  },
] as const;

type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number]["id"];

export default function SettingsPage() {
  const { user, loading, openAuthModal, signOut } = useAuth();
  const { showToast } = useToast();
  const router = useRouter();
  const [query, setQuery] = useState("");

  const [profile, setProfile] = useState<ProfileRow | null>(null);
  const [blocked, setBlocked] = useState<BlockedProfile[]>([]);
  const [blockedFilter, setBlockedFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const [messageBusy, setMessageBusy] = useState(false);
  const [receiptsBusy, setReceiptsBusy] = useState(false);
  const [sessions, setSessions] = useState<ActiveSession[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [sessionsBusy, setSessionsBusy] = useState(false);
  const [unblocking, setUnblocking] = useState<string | null>(null);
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

  const load = useCallback(async () => {
    if (!user) return;

    const [profileRow, blockedRows] = await Promise.all([
      getProfileById(user.id),
      listBlockedUsers(user.id),
    ]);

    setProfile(profileRow);
    setBlocked(blockedRows);
  }, [user]);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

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

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center py-24">
        <Loader className="h-6 w-6 animate-spin text-accent" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="flex flex-1 items-center justify-center px-4 pb-16">
        <div className="w-full max-w-md rounded-2xl border border-white/[0.06] bg-white/[0.03] p-8 text-center">
          <span className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl border border-accent/30 bg-accent/10 text-accent">
            <UserRound className="h-6 w-6" />
          </span>
          <h1 className="text-xl font-semibold text-white">Sign in for settings</h1>
          <p className="mt-2 text-sm text-slate-400">
            Manage your account privacy, blocked users and profile.
          </p>
          <button
            type="button"
            onClick={() => openAuthModal("Sign in to open your settings.")}
            className="mt-6 flex h-11 w-full items-center justify-center rounded-xl bg-accent text-sm font-semibold text-[#04120a] transition hover:brightness-110"
          >
            Sign in
          </button>
        </div>
      </div>
    );
  }

  const isPrivate = profile?.is_private ?? false;
  const searchTerm = query.trim().toLowerCase();
  const matches = (id: SettingsSectionId) => {
    if (!searchTerm) return true;
    const section = SETTINGS_SECTIONS.find((item) => item.id === id);
    if (!section) return true;
    return [section.label, ...section.keywords].some((keyword) =>
      keyword.toLowerCase().includes(searchTerm),
    );
  };
  const anySectionVisible = SETTINGS_SECTIONS.some((section) =>
    matches(section.id),
  );
  const blockedTerm = blockedFilter.trim().toLowerCase();
  const filteredBlocked = blockedTerm
    ? blocked.filter(
        (item) =>
          item.username.toLowerCase().includes(blockedTerm) ||
          (item.display_name ?? "").toLowerCase().includes(blockedTerm),
      )
    : blocked;

  async function togglePrivacy() {
    if (!profile || busy) return;

    const next = !isPrivate;
    setBusy(true);
    setError(null);
    setProfile({ ...profile, is_private: next });

    const updateError = await setAccountPrivacy(user!.id, next);
    setBusy(false);

    if (updateError) {
      setProfile({ ...profile, is_private: !next });
      setError(updateError);
      return;
    }

    showToast(
      next
        ? "Your account is now private."
        : "Your account is now public.",
      "success",
    );
  }

  async function toggleMessageRequests() {
    if (!profile || messageBusy) return;

    const next = !profile.message_requests_enabled;
    setMessageBusy(true);
    setError(null);
    setProfile({ ...profile, message_requests_enabled: next });

    const updateError = await setMessageRequests(user!.id, next);
    setMessageBusy(false);

    if (updateError) {
      setProfile({ ...profile, message_requests_enabled: !next });
      setError(updateError);
      return;
    }

    showToast(
      next ? "Message requests are on." : "Message requests are off.",
      "success",
    );
  }

  async function toggleReadReceipts() {
    if (!profile || receiptsBusy) return;

    const next = !profile.read_receipts_enabled;
    setReceiptsBusy(true);
    setError(null);
    setProfile({ ...profile, read_receipts_enabled: next });

    const updateError = await setReadReceipts(user!.id, next);
    setReceiptsBusy(false);

    if (updateError) {
      setProfile({ ...profile, read_receipts_enabled: !next });
      setError(updateError);
      return;
    }

    showToast(next ? "Read receipts are on." : "Read receipts are off.", "success");
  }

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

  async function handleUnblock(id: string) {
    if (unblocking) return;

    const target = blocked.find((item) => item.id === id);
    if (
      !await confirmDialog(
        `Unblock @${target?.username ?? "this player"}? They will be able to click and message you again.`,
      )
    ) {
      return;
    }

    setUnblocking(id);
    setError(null);

    const result = await unblockUser(id);
    if (result) {
      setError(result);
    } else {
      setBlocked((current) => current.filter((item) => item.id !== id));
    }

    setUnblocking(null);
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

  return (
    <div className="mx-auto w-full max-w-2xl px-4 pb-10 pt-6 sm:px-6">
      <Link
        href="/"
        className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 transition-colors hover:text-accent"
      >
        <ArrowLeft className="h-4 w-4" />
        Back to feed
      </Link>

      <h1 className="mt-4 text-2xl font-semibold tracking-tight text-white sm:text-3xl">
        Settings
      </h1>
      <p className="mt-1 text-sm text-slate-400">
        Your account, privacy, messaging and security.
      </p>

      <div className="relative mt-5">
        <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search settings"
          aria-label="Search settings"
          className="h-11 w-full rounded-xl border border-white/[0.08] bg-white/[0.04] pl-10 pr-4 text-sm text-white placeholder:text-slate-500 focus:border-accent/50 focus:outline-none focus:ring-2 focus:ring-accent/30"
        />
      </div>

      <nav
        aria-label="Settings sections"
        className="mt-3 flex flex-wrap gap-2"
      >
        {SETTINGS_SECTIONS.map((section) => (
          <a
            key={section.id}
            href={`#${section.id}`}
            className="rounded-full border border-white/[0.08] bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-slate-300 transition-colors hover:border-accent/40 hover:text-accent"
          >
            {section.label}
          </a>
        ))}
      </nav>

      {!anySectionVisible && (
        <div className="mt-6 rounded-2xl border border-white/[0.08] bg-white/[0.03] p-8 text-center">
          <Search className="mx-auto h-8 w-8 text-slate-600" />
          <p className="mt-3 text-sm font-medium text-white">
            No settings match “{query.trim()}”
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Try “security”, “messages”, “block” or “help”.
          </p>
        </div>
      )}

      {error && (
        <p className="mt-4 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
          {error}
        </p>
      )}
      <section
        id="account"
        data-settings-section="account"
        hidden={!matches("account")}
        className="mt-5 scroll-mt-24 rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5"
      >
        <h2 className="text-sm font-semibold text-white">Account</h2>
        <p className="mt-1 text-xs text-slate-500">
          Signed in as {user.email ?? "your ForgeVyn account"}.
        </p>

        <div className="mt-4 flex flex-wrap gap-2">
          <Link
            href="/profile"
            className="inline-flex h-10 items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3.5 text-sm font-medium text-slate-200 transition-colors hover:text-accent"
          >
            <UserRound className="h-4 w-4" />
            Edit profile
          </Link>
          <Link
            href="/messages"
            className="inline-flex h-10 items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3.5 text-sm font-medium text-slate-200 transition-colors hover:text-accent"
          >
            <MessageCircle className="h-4 w-4" />
            Messages
          </Link>
          <button
            type="button"
            onClick={async () => {
              await signOut();
              router.push("/");
            }}
            className="inline-flex h-10 items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3.5 text-sm font-medium text-slate-200 transition-colors hover:text-rose-300"
          >
            <LogOut className="h-4 w-4" />
            Sign out
          </button>
        </div>
      </section>

      <section
        id="privacy"
        data-settings-section="privacy"
        hidden={!matches("privacy")}
        className="mt-4 scroll-mt-24 rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
              {isPrivate ? (
                <Lock className="h-4 w-4 text-accent" />
              ) : (
                <Unlock className="h-4 w-4 text-slate-400" />
              )}
              {isPrivate ? "Private account" : "Public account"}
            </h2>
            <p className="mt-1 max-w-md text-xs leading-5 text-slate-500">
              {isPrivate
                ? "Only people you clicked can click you back. Your profile stays visible."
                : "Anyone can click you and see your profile."}
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <span
              className={`text-[11px] font-medium ${isPrivate ? "text-slate-500" : "text-white"}`}
            >
              Public
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={isPrivate}
              aria-label="Private account"
              onClick={() => void togglePrivacy()}
              disabled={!profile || busy}
              className={`relative h-7 w-12 rounded-full transition-colors disabled:opacity-50 ${
                isPrivate ? "bg-accent" : "bg-white/15"
              }`}
            >
              <span
                className={`absolute top-1 h-5 w-5 rounded-full bg-white transition-all ${
                  isPrivate ? "left-6" : "left-1"
                }`}
              />
            </button>
            <span
              className={`text-[11px] font-medium ${isPrivate ? "text-accent" : "text-slate-500"}`}
            >
              Private
            </span>
          </div>
        </div>
      </section>

      <section
        id="messaging"
        data-settings-section="messaging"
        hidden={!matches("messaging")}
        className="mt-4 scroll-mt-24 rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
              <MessageCircle className="h-4 w-4 text-accent" />
              Message requests
            </h2>
            <p className="mt-1 max-w-md text-xs leading-5 text-slate-500">
              When on, people you haven&apos;t clicked must send a request
              before they can message you. Private accounts always ask for a
              request from people you haven&apos;t clicked.
            </p>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={profile?.message_requests_enabled ?? false}
            aria-label="Message requests"
            onClick={() => void toggleMessageRequests()}
            disabled={!profile || messageBusy}
            className={`relative h-7 w-12 shrink-0 rounded-full transition-colors disabled:opacity-50 ${
              profile?.message_requests_enabled ? "bg-accent" : "bg-white/15"
            }`}
          >
            <span
              className={`absolute top-1 h-5 w-5 rounded-full bg-white transition-all ${
                profile?.message_requests_enabled ? "left-6" : "left-1"
              }`}
            />
          </button>
        </div>
      </section>

      <section
        data-settings-section="messaging"
        hidden={!matches("messaging")}
        className="mt-4 rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
              {profile?.read_receipts_enabled !== false ? (
                <Eye className="h-4 w-4 text-accent" />
              ) : (
                <EyeOff className="h-4 w-4 text-slate-400" />
              )}
              Read receipts
            </h2>
            <p className="mt-1 max-w-md text-xs leading-5 text-slate-500">
              When off, you won&apos;t see when others read your messages, and
              they won&apos;t see when you read theirs.
            </p>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={profile?.read_receipts_enabled !== false}
            aria-label="Read receipts"
            onClick={() => void toggleReadReceipts()}
            disabled={!profile || receiptsBusy}
            className={`relative h-7 w-12 shrink-0 rounded-full transition-colors disabled:opacity-50 ${
              profile?.read_receipts_enabled !== false ? "bg-accent" : "bg-white/15"
            }`}
          >
            <span
              className={`absolute top-1 h-5 w-5 rounded-full bg-white transition-all ${
                profile?.read_receipts_enabled !== false ? "left-6" : "left-1"
              }`}
            />
          </button>
        </div>
      </section>

      <section
        id="sessions"
        data-settings-section="security"
        hidden={!matches("security")}
        className="mt-4 scroll-mt-24 rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5"
      >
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

      <section
        id="blocked"
        data-settings-section="blocked"
        hidden={!matches("blocked")}
        className="mt-4 scroll-mt-24 rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5"
      >
        <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
          <ShieldBan className="h-4 w-4 text-rose-300" />
          Blocked users
        </h2>
        <p className="mt-1 text-xs text-slate-500">
          Blocked users cannot click, message or interact with you.
        </p>

        {blocked.length > 0 && (
          <input
            value={blockedFilter}
            onChange={(event) => setBlockedFilter(event.target.value)}
            placeholder="Search blocked users"
            aria-label="Search blocked users"
            className="mt-4 h-10 w-full rounded-xl border border-white/[0.08] bg-black/30 px-3 text-xs text-white placeholder:text-slate-500 focus:border-accent/50 focus:outline-none focus:ring-2 focus:ring-accent/30"
          />
        )}

        {blocked.length === 0 ? (
          <p className="mt-4 text-sm text-slate-500">You haven&apos;t blocked anyone.</p>
        ) : filteredBlocked.length === 0 ? (
          <p className="mt-4 text-sm text-slate-500">No blocked users match.</p>
        ) : (
          <ul className="mt-4 divide-y divide-white/[0.06]">
            {filteredBlocked.map((item) => (
              <li key={item.id} className="flex items-center gap-3 py-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/10 bg-black/30 text-slate-500">
                  {item.avatar_url ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={item.avatar_url} alt="" className="h-full w-full object-cover" />
                  ) : (
                    <UserRound className="h-4 w-4" />
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-white">
                    {item.display_name ?? item.username}
                  </span>
                  <span className="block truncate text-xs text-slate-500">
                    @{item.username}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => void handleUnblock(item.id)}
                  disabled={unblocking === item.id}
                  className="rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:text-accent disabled:opacity-50"
                >
                  {unblocking === item.id ? "Unblocking…" : "Unblock"}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section
        id="help"
        data-settings-section="help"
        hidden={!matches("help")}
        className="mt-4 scroll-mt-24 rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5"
      >
        <h2 className="text-sm font-semibold text-white">Help & legal</h2>
        <p className="mt-1 text-xs text-slate-500">
          Support, community rules and policies.
        </p>
        <div className="mt-4 grid gap-2 sm:grid-cols-2">
          {[
            { href: "/support", label: "Support" },
            { href: "/terms", label: "Terms of Service" },
            { href: "/privacy", label: "Privacy Policy" },
            { href: "/content-policy", label: "Content Policy" },
          ].map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="flex items-center justify-between rounded-xl border border-white/[0.06] bg-black/20 px-3.5 py-2.5 text-xs font-medium text-slate-300 transition-colors hover:border-accent/30 hover:text-accent"
            >
              {item.label}
              <span aria-hidden="true">→</span>
            </Link>
          ))}
        </div>
      </section>

      <section
        id="security"
        data-settings-section="security"
        hidden={!matches("security")}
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

      <section
        data-settings-section="security"
        hidden={!matches("security")}
        className="mt-4 rounded-2xl border border-rose-500/20 bg-rose-500/[0.04] p-5"
      >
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

      <p className="mt-4 text-xs text-slate-600">
        To block someone, open their profile and use the Block button.
      </p>
    </div>
  );
}
