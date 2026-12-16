"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { ArrowLeft, CheckCircle2, KeyRound, Loader } from "lucide-react";
import { supabase } from "@/lib/supabase/client";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;

    setBusy(true);
    setError(null);

    const { error: resetError } = await supabase.auth.resetPasswordForEmail(
      email.trim(),
      { redirectTo: `${window.location.origin}/reset-password` },
    );

    setBusy(false);

    if (resetError) setError(resetError.message);
    else setSent(true);
  }

  return (
    <div className="flex flex-1 items-center justify-center px-4 py-16">
      <div className="w-full max-w-md">
        <Link
          href="/login"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 transition-colors hover:text-accent"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to sign in
        </Link>

        <div className="mt-4 rounded-2xl border border-white/[0.06] bg-white/[0.03] p-6 sm:p-8">
          <span className="flex h-12 w-12 items-center justify-center rounded-xl border border-accent/30 bg-accent/10 text-accent">
            <KeyRound className="h-6 w-6" />
          </span>
          <h1 className="mt-4 text-xl font-semibold text-white">
            Reset your password
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Enter your account email and we&apos;ll send a reset link.
          </p>

          {sent ? (
            <div className="mt-6 flex items-start gap-2 rounded-xl border border-accent/30 bg-accent/10 p-4 text-sm text-accent">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              <p>
                Check your inbox for the reset link. Open it on this device to
                choose a new password.
              </p>
            </div>
          ) : (
            <form onSubmit={submit} className="mt-6 space-y-4">
              <label className="block">
                <span className="text-xs text-slate-400">Email</span>
                <input
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  required
                  autoComplete="email"
                  placeholder="you@example.com"
                  className="mt-1.5 h-11 w-full rounded-xl border border-white/[0.08] bg-black/30 px-4 text-sm text-white placeholder:text-slate-600 focus:border-accent/50 focus:outline-none focus:ring-2 focus:ring-accent/30"
                />
              </label>

              {error && (
                <p className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
                  {error}
                </p>
              )}

              <button
                type="submit"
                disabled={busy || !email.trim()}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-accent text-sm font-semibold text-[#04120a] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy && <Loader className="h-4 w-4 animate-spin" />}
                Send reset link
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
