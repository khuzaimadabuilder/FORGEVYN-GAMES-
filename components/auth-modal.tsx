"use client";

import {
  createContext,
  useContext,
  useEffect,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Gamepad2,
  Loader,
  Lock,
  Mail,
  X,
} from "lucide-react";
import type { User } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase/client";
import { ensureChatIdentity } from "@/lib/chat/use-chat-identity";
import { PasswordField } from "@/components/password-field";
import { Turnstile, TURNSTILE_SITE_KEY } from "@/components/turnstile";
import { MfaVerify } from "@/components/mfa-verify";
import { getMfaState } from "@/lib/mfa";

/**
 * Authentication toolkit:
 * - <AuthProvider>  — wraps the app in app/layout.tsx; tracks the signed-in
 *                     user (via Supabase auth cookies) and renders the modal.
 * - useAuth()       — { user, loading, openAuthModal, signOut } from anywhere.
 * - <AuthForm>      — the shared sign-in / sign-up form (login page + modal).
 *
 * Opening the modal: `const { openAuthModal } = useAuth();` then
 * `openAuthModal("Sign in to like games")` — e.g. from a like/save button.
 */

export type DeveloperProfile = {
  id: string;
  username: string;
  tier: string;
  developer_name: string;
  team_name: string;
  bio: string;
  storage_used_bytes: number;
  storage_limit_bytes: number;
  monetization_status: string;
  is_monetized: boolean;
  is_founding_dev: boolean;
  founding_dev_number: number | null;
};

type AuthContextValue = {
  user: User | null;
  loading: boolean;
  developer: DeveloperProfile | null;
  developerLoading: boolean;
  refreshDeveloper: () => void;
  openAuthModal: (reason?: string) => void;
  signOut: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);

  if (!context) {
    throw new Error(
      "useAuth must be used inside <AuthProvider> (wired up in app/layout.tsx).",
    );
  }

  return context;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [developer, setDeveloper] = useState<DeveloperProfile | null>(null);
  const [developerLoading, setDeveloperLoading] = useState(true);
  const [developerToken, setDeveloperToken] = useState(0);
  const [modalOpen, setModalOpen] = useState(false);
  const [reason, setReason] = useState<string | null>(null);
  const [mfaRequired, setMfaRequired] = useState(false);
  const router = useRouter();

  // Fires INITIAL_SESSION immediately, then on every sign-in/out/refresh.
  useEffect(() => {
    const { data: subscription } = supabase.auth.onAuthStateChange(
      (_event, session) => {
        setUser(session?.user ?? null);
        setLoading(false);

        // Signed in — no reason to keep the modal around.
        if (session?.user) setModalOpen(false);

        // Deferred so no Supabase call runs inside the auth callback. When the
        // account has a verified factor but this session is only aal1, a
        // blocking code step is shown before the app can be used.
        queueMicrotask(async () => {
          const state = await getMfaState();
          setMfaRequired(Boolean(session?.user) && state.needsCode);
        });
      },
    );

    return () => subscription.subscription.unsubscribe();
  }, []);

  // Silently provision chat keys for every signed-in user so direct messages
  // don't depend on the other person visiting /messages first.
  useEffect(() => {
    const userId = user?.id;
    if (!userId) return;

    queueMicrotask(() => {
      void ensureChatIdentity(userId).catch(() => {
        // Key provisioning retries next session; chat stays usable meanwhile.
      });
    });
  }, [user]);

  // Developer status is the real permission layer: a developer_profiles row
  // is what unlocks the Studio, publishing, earnings and dev settings.
  useEffect(() => {
    const userId = user?.id;
    let cancelled = false;

    async function loadDeveloper() {
      if (!userId) {
        if (!cancelled) {
          setDeveloper(null);
          setDeveloperLoading(false);
        }
        return;
      }

      if (!cancelled) setDeveloperLoading(true);

      try {
        const [profileResult, developerResult] = await Promise.all([
          supabase
            .from("profiles")
            .select("username, tier")
            .eq("id", userId)
            .single(),
          supabase
            .from("developer_profiles")
            .select(
              "id, developer_name, team_name, bio, storage_used_bytes, storage_limit_bytes, monetization_status, is_monetized, is_founding_dev, founding_dev_number",
            )
            .eq("id", userId)
            .maybeSingle(),
        ]);

        if (cancelled) return;

        let devResult = developerResult;
        if (developerResult.error?.code === "PGRST204" ||
            /column .* does not exist/i.test(developerResult.error?.message ?? "")) {
          // Graceful fallback before the monetization migration is applied.
          devResult = await supabase
            .from("developer_profiles")
            .select(
              "id, developer_name, team_name, bio, storage_used_bytes, storage_limit_bytes, monetization_status",
            )
            .eq("id", userId)
            .maybeSingle();
        }

        const profile = profileResult.data;
        const dev = devResult.data;

        if (
          profileResult.error ||
          devResult.error ||
          !profile ||
          !dev
        ) {
          setDeveloper(null);
          setDeveloperLoading(false);
          return;
        }

        setDeveloper({
          id: dev.id,
          username: profile.username,
          tier: profile.tier,
          developer_name: dev.developer_name,
          team_name: dev.team_name,
          bio: dev.bio,
          storage_used_bytes: Number(dev.storage_used_bytes ?? 0),
          storage_limit_bytes: Number(dev.storage_limit_bytes ?? 0),
          monetization_status: String(dev.monetization_status ?? "pending"),
          is_monetized: Boolean(dev.is_monetized),
          is_founding_dev: Boolean(dev.is_founding_dev),
          founding_dev_number:
            typeof dev.founding_dev_number === "number"
              ? dev.founding_dev_number
              : null,
        });
        setDeveloperLoading(false);
      } catch {
        if (!cancelled) {
          setDeveloper(null);
          setDeveloperLoading(false);
        }
      }
    }

    void loadDeveloper();

    return () => {
      cancelled = true;
    };
  }, [user?.id, developerToken]);

  function openAuthModal(nextReason?: string) {
    setReason(nextReason ?? null);
    setModalOpen(true);
  }

  function refreshDeveloper() {
    setDeveloperToken((token) => token + 1);
  }

  async function signOut() {
    await supabase.auth.signOut();
    router.refresh();
  }

  const value: AuthContextValue = {
    user,
    loading,
    developer,
    developerLoading,
    refreshDeveloper,
    openAuthModal,
    signOut,
  };

  return (
    <AuthContext.Provider value={value}>
      {children}
      {modalOpen && (
        <AuthModalPanel reason={reason} onClose={() => setModalOpen(false)} />
      )}
      {mfaRequired && (
        <div
          className="fixed inset-0 z-[300] flex items-center justify-center overflow-y-auto bg-black/90 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Two-factor verification"
        >
          <div className="w-full max-w-md">
            <MfaVerify
              onVerified={() => setMfaRequired(false)}
              heading="Two-factor verification"
              description="This account has an authenticator app. Enter the 6-digit code to finish signing in."
            />
            <button
              type="button"
              onClick={() => void signOut()}
              className="mt-3 w-full rounded-xl border border-white/10 bg-white/5 px-4 py-2.5 text-xs font-medium text-slate-300 transition-colors hover:text-white"
            >
              Sign out instead
            </button>
          </div>
        </div>
      )}
    </AuthContext.Provider>
  );
}

function AuthModalPanel({
  reason,
  onClose,
}: {
  reason: string | null;
  onClose: () => void;
}) {
  // Lock page scroll and close on Escape while the modal is open.
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };

    window.addEventListener("keydown", onKeyDown);

    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Sign in or create an account"
    >
      <div
        className="relative w-full max-w-md rounded-2xl border border-white/10 bg-[#0b1220] p-6 shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="absolute right-3 top-3 rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-white/10 hover:text-white"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="mb-5 flex items-center gap-2.5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-accent/30 bg-accent/10 text-accent">
            <Gamepad2 className="h-5 w-5" />
          </span>
          <div>
            <p className="text-sm font-semibold text-white">Welcome to ForgeVyn</p>
            {reason && <p className="mt-0.5 text-xs text-slate-400">{reason}</p>}
          </div>
        </div>

        <AuthForm onSuccess={onClose} />
      </div>
    </div>
  );
}

type AuthMode = "signin" | "signup";

const USERNAME_PATTERN = /^[A-Za-z0-9_]{3,30}$/;

const INPUT_CLASS =
  "h-11 w-full rounded-xl border border-white/[0.08] bg-black/30 px-4 text-sm text-white placeholder:text-slate-600 focus:border-accent/50 focus:outline-none focus:ring-2 focus:ring-accent/30";

/**
 * The shared auth form. `redirectTo` navigates after success (the login page
 * sends you to /studio); inside the modal it just closes and you stay put.
 */
export function AuthForm({
  redirectTo,
  onSuccess,
}: {
  redirectTo?: string;
  onSuccess?: () => void;
}) {
  const [mode, setMode] = useState<AuthMode>("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [username, setUsername] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [awaitingConfirmation, setAwaitingConfirmation] = useState(false);
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaNonce, setCaptchaNonce] = useState(0);
  const router = useRouter();

  function resetCaptcha() {
    setCaptchaToken(null);
    setCaptchaNonce((value) => value + 1);
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);

    if (TURNSTILE_SITE_KEY && !captchaToken) {
      setError("Please complete the quick security check.");
      return;
    }

    const trimmedEmail = email.trim();

    if (mode === "signup") {
      if (!USERNAME_PATTERN.test(username.trim())) {
        setError("Username must be 3-30 characters — letters, numbers or underscores.");
        return;
      }

      if (password.length < 6) {
        setError("Password must be at least 6 characters.");
        return;
      }

      if (!acceptedTerms) {
        setError("Please agree to the terms and confirm you are 13 or older.");
        return;
      }
    }

    setBusy(true);

    if (mode === "signin") {
      // Server route: per-account lockout + attempt logging live there, and the
      // password never touches our own storage or logs.
      const response = await fetch("/api/auth/sign-in", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: trimmedEmail,
          password,
          captchaToken: captchaToken ?? undefined,
        }),
      });

      const payload = (await response.json().catch(() => null)) as {
        accessToken?: string;
        refreshToken?: string;
        error?: string;
      } | null;

      if (!response.ok || !payload?.accessToken || !payload?.refreshToken) {
        setError(payload?.error ?? "Could not sign in. Please try again.");
        resetCaptcha();
        setBusy(false);
        return;
      }

      await supabase.auth.setSession({
        access_token: payload.accessToken,
        refresh_token: payload.refreshToken,
      });

      setBusy(false);
      onSuccess?.();

      if (redirectTo) {
        router.push(redirectTo);
        router.refresh();
      }

      return;
    }

    // `options.data.username` is picked up by the on_auth_user_created
    // database trigger, which creates the profiles row automatically.
    const { data, error: signUpError } = await supabase.auth.signUp({
      email: trimmedEmail,
      password,
      options: {
        data: { username: username.trim() },
        captchaToken: captchaToken ?? undefined,
      },
    });

    if (signUpError) {
      // Generic on purpose: the message must never reveal whether an email
      // already has an account.
      setError("We couldn't create your account. Check your details and try again.");
      resetCaptcha();
      setBusy(false);
      return;
    }

    // No session means this Supabase project requires email confirmation.
    if (!data.session) {
      setAwaitingConfirmation(true);
      setBusy(false);
      return;
    }

    setBusy(false);
    onSuccess?.();

    if (redirectTo) {
      router.push(redirectTo);
      router.refresh();
    }
  }

  if (awaitingConfirmation) {
    return (
      <div className="space-y-4">
        <div className="flex items-start gap-3 rounded-xl border border-accent/30 bg-accent/10 p-4 text-sm text-accent">
          <Mail className="mt-0.5 h-4 w-4 shrink-0" />
          <p>
            Check your inbox — we sent a confirmation link to{" "}
            <span className="font-medium">{email.trim()}</span>. Click it, then
            sign in here to unlock everything.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setAwaitingConfirmation(false);
            setMode("signin");
          }}
          className="h-11 w-full rounded-xl border border-white/10 bg-white/5 text-sm font-medium text-white transition-colors hover:bg-white/10"
        >
          Back to sign in
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4" noValidate>
      <div
        role="group"
        aria-label="Authentication mode"
        className="flex rounded-xl border border-white/[0.08] bg-white/[0.04] p-1"
      >
        <button
          type="button"
          onClick={() => {
            setMode("signin");
            setError(null);
          }}
          aria-pressed={mode === "signin"}
          className={`flex-1 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
            mode === "signin"
              ? "bg-accent/15 text-accent"
              : "text-slate-400 hover:text-white"
          }`}
        >
          Sign In
        </button>
        <button
          type="button"
          onClick={() => {
            setMode("signup");
            setError(null);
          }}
          aria-pressed={mode === "signup"}
          className={`flex-1 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
            mode === "signup"
              ? "bg-accent/15 text-accent"
              : "text-slate-400 hover:text-white"
          }`}
        >
          Create Account
        </button>
      </div>

      {mode === "signup" && (
        <label className="block">
          <span className="text-xs text-slate-400">Username</span>
          <input
            type="text"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            placeholder="neon_builder"
            autoComplete="username"
            maxLength={30}
            className={`mt-1.5 ${INPUT_CLASS}`}
          />
          <span className="mt-1 block text-xs text-slate-500">
            Your public @handle — 3-30 letters, numbers or underscores.
          </span>
        </label>
      )}

      <label className="block">
        <span className="text-xs text-slate-400">Email</span>
        <input
          type="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="you@example.com"
          autoComplete="email"
          required
          className={`mt-1.5 ${INPUT_CLASS}`}
        />
      </label>

      <label className="block">
        <span className="text-xs text-slate-400">Password</span>
        <PasswordField
          value={password}
          onChange={setPassword}
          placeholder="••••••••"
          autoComplete={mode === "signup" ? "new-password" : "current-password"}
          required
          minLength={6}
          className={`mt-1.5 ${INPUT_CLASS}`}
        />
      </label>

      {mode === "signin" && (
        <div className="flex justify-end">
          <a
            href="/forgot-password"
            className="text-xs font-medium text-accent hover:underline"
          >
            Forgot password?
          </a>
        </div>
      )}

      {mode === "signup" && (
        <label className="flex items-start gap-2.5 rounded-xl border border-white/[0.08] bg-white/[0.03] p-3 text-xs leading-5 text-slate-400">
          <input
            type="checkbox"
            checked={acceptedTerms}
            onChange={(event) => setAcceptedTerms(event.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0 accent-[#22c55e]"
          />
          <span>
            I am 13 or older and agree to the{" "}
            <Link href="/terms" className="text-accent hover:underline">
              Terms
            </Link>
            ,{" "}
            <Link href="/privacy" className="text-accent hover:underline">
              Privacy Policy
            </Link>{" "}
            and{" "}
            <Link href="/content-policy" className="text-accent hover:underline">
              Content Policy
            </Link>
            .
          </span>
        </label>
      )}

      <Turnstile key={captchaNonce} onToken={setCaptchaToken} />

      {error && (
        <p className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
          <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          {error}
        </p>
      )}

      <button
        type="submit"
        disabled={
          busy ||
          (mode === "signup" && !acceptedTerms) ||
          (Boolean(TURNSTILE_SITE_KEY) && !captchaToken)
        }
        className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-accent text-sm font-semibold text-[#04120a] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:brightness-100"
      >
        {busy && <Loader className="h-4 w-4 animate-spin" />}
        {mode === "signin" ? "Sign in" : "Create account"}
      </button>
    </form>
  );
}


