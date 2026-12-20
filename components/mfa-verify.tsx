"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { KeyRound, Loader, ShieldCheck } from "lucide-react";
import { verifyTotpCode } from "@/lib/mfa";

/**
 * Six-digit authenticator code entry. Used by the sign-in flow and by the
 * moderator/developer gates. It never signs the user out automatically.
 */
export function MfaVerify({
  onVerified,
  onCancel,
  heading = "Enter your authenticator code",
  description = "Open your authenticator app and enter the 6-digit code for ForgeVyn.",
  compact = false,
}: {
  onVerified: () => void;
  onCancel?: () => void;
  heading?: string;
  description?: string;
  compact?: boolean;
}) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;

    setBusy(true);
    setError(null);

    const result = await verifyTotpCode(code);
    setBusy(false);

    if (result) {
      setError(result);
      setCode("");
      inputRef.current?.focus();
      return;
    }

    onVerified();
  }

  return (
    <div
      className={
        compact
          ? "rounded-2xl border border-accent/25 bg-accent/[0.06] p-5"
          : "rounded-2xl border border-white/10 bg-[#0b1220] p-6"
      }
    >
      <div className="flex items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-accent/30 bg-accent/10 text-accent">
          <KeyRound className="h-5 w-5" />
        </span>
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-white">{heading}</h2>
          <p className="mt-1 text-xs leading-5 text-slate-400">{description}</p>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="mt-4 space-y-3">
        <label className="block">
          <span className="text-xs text-slate-400">6-digit code</span>
          <input
            ref={inputRef}
            value={code}
            onChange={(event) =>
              setCode(event.target.value.replace(/\D/g, "").slice(0, 6))
            }
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]*"
            maxLength={6}
            placeholder="123456"
            aria-label="Authenticator code"
            className="mt-1.5 h-12 w-full rounded-xl border border-white/[0.08] bg-black/30 text-center text-xl font-semibold tracking-[0.5em] text-white placeholder:text-slate-700 focus:border-accent/50 focus:outline-none focus:ring-2 focus:ring-accent/30"
          />
        </label>

        {error && (
          <p className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
            {error}
          </p>
        )}

        <div className="flex gap-2">
          <button
            type="submit"
            disabled={busy || code.length !== 6}
            className="flex h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-accent text-sm font-semibold text-[#04120a] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? (
              <Loader className="h-4 w-4 animate-spin" />
            ) : (
              <ShieldCheck className="h-4 w-4" />
            )}
            {busy ? "Verifying…" : "Verify code"}
          </button>

          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="h-11 rounded-xl border border-white/10 bg-white/5 px-4 text-sm font-medium text-slate-300 transition-colors hover:text-white"
            >
              Cancel
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
