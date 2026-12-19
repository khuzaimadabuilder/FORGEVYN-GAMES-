"use client";

import { useEffect, useState, type FormEvent } from "react";
import { AlertTriangle, CheckCircle2, Flag, X } from "lucide-react";
import { supabase } from "@/lib/supabase/client";
import { useAuth } from "@/components/auth-modal";
import { useToast } from "@/components/toast";

export type SafetyReportTarget =
  | { type: "user"; userId: string; username: string }
  | {
      type: "message";
      messageId: string;
      conversationId: string;
      reportedUserId: string;
      reportedText: string;
    };

export const SAFETY_REPORT_REASONS = [
  { value: "harassment", label: "Harassment", hint: "Bullying, threats or targeted abuse." },
  { value: "spam", label: "Spam", hint: "Unsolicited links, ads or repeated messages." },
  { value: "hate", label: "Hate", hint: "Hate speech or hateful content." },
  { value: "impersonation", label: "Impersonation", hint: "Pretending to be someone else." },
  { value: "inappropriate", label: "Inappropriate", hint: "Explicit or otherwise unsafe content." },
  { value: "other", label: "Other", hint: "Something else our moderators should see." },
] as const;

type Reason = (typeof SAFETY_REPORT_REASONS)[number]["value"];

function friendlyError(error: { code?: string; message?: string }): string {
  const message = error.message ?? "";

  if (message.includes("too fast")) {
    return "You're doing that too fast. Try again in a few minutes.";
  }
  if (error.code === "23505") {
    return "You've already reported this. Our moderators will review it.";
  }
  if (error.code === "42501") {
    return "Sign in to send a report.";
  }
  if (error.code === "42P01" || error.code === "PGRST205" || error.code === "42883") {
    return "Reporting isn't set up yet. Ask the admin to run supabase/safety-batch.sql.";
  }
  if (error.code === "23514") {
    return "Please choose a valid reason.";
  }

  return "Couldn't send the report just now. Please try again.";
}

/**
 * Report a player or a single chat message. Message reports include the
 * decrypted text the reporter saw — moderators cannot decrypt chat themselves.
 */
export function SafetyReportModal({
  target,
  onClose,
}: {
  target: SafetyReportTarget;
  onClose: () => void;
}) {
  const { user, openAuthModal } = useAuth();
  const { showToast } = useToast();
  const [reason, setReason] = useState<Reason | null>(null);
  const [details, setDetails] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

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

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    if (!user) {
      openAuthModal("Sign in to send a report.");
      return;
    }

    if (!reason) {
      setError("Choose a reason so our moderators know what happened.");
      return;
    }

    setBusy(true);

    try {
      if (target.type === "user") {
        const { error: insertError } = await supabase.from("user_reports").insert({
          reporter_id: user.id,
          reported_user_id: target.userId,
          reason,
          details: details.trim().slice(0, 2000),
        });

        if (insertError) {
          setError(friendlyError(insertError));
          return;
        }
      } else {
        const { error: insertError } = await supabase.from("message_reports").insert({
          reporter_id: user.id,
          message_id: target.messageId,
          conversation_id: target.conversationId,
          reported_user_id: target.reportedUserId,
          reported_text: target.reportedText.trim().slice(0, 2000),
          reason,
          details: details.trim().slice(0, 2000),
        });

        if (insertError) {
          setError(friendlyError(insertError));
          return;
        }
      }

      setSent(true);
      showToast("Report sent — thanks for helping keep ForgeVyn safe.", "success");
    } catch {
      setError("Couldn't send the report just now. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const title =
    target.type === "user"
      ? `Report @${target.username}`
      : "Report this message";

  return (
    <div
      className="fixed inset-0 z-[150] flex items-end justify-center bg-black/75 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="safety-report-title"
    >
      <div
        className="animate-slide-up max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-3xl border border-white/10 bg-[#0b1424] p-5 shadow-2xl sm:rounded-3xl sm:animate-pop"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="safety-report-title" className="text-lg font-semibold text-white">
              {title}
            </h2>
            <p className="mt-1 text-xs leading-5 text-slate-400">
              {target.type === "message"
                ? "Your moderators will see the message text you reported. Only report messages you can see."
                : "Only moderators can see reports. Your username is never shown to the reported player."}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close report"
            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {sent ? (
          <div className="py-8 text-center">
            <CheckCircle2 className="mx-auto h-12 w-12 text-accent" />
            <p className="mt-4 text-base font-semibold text-white">Report sent</p>
            <p className="mt-1 text-sm text-slate-400">
              Thanks — our moderators will review it.
            </p>
            <button
              type="button"
              onClick={onClose}
              className="mt-6 w-full rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-[#04120a] transition hover:brightness-110"
            >
              Done
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-5" noValidate>
            {target.type === "message" && target.reportedText && (
              <blockquote className="mb-4 rounded-xl border border-white/[0.08] bg-white/[0.03] p-3 text-xs leading-5 text-slate-300">
                <span className="line-clamp-4 whitespace-pre-wrap break-words">
                  “{target.reportedText}”
                </span>
              </blockquote>
            )}

            <fieldset>
              <legend className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                Why are you reporting this?
              </legend>
              <div className="mt-2 space-y-1.5">
                {SAFETY_REPORT_REASONS.map((item) => {
                  const active = reason === item.value;
                  return (
                    <label
                      key={item.value}
                      className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition-colors ${
                        active
                          ? "border-rose-400/50 bg-rose-500/10"
                          : "border-white/[0.08] bg-white/[0.02] hover:border-white/20"
                      }`}
                    >
                      <input
                        type="radio"
                        name="safety-report-reason"
                        value={item.value}
                        checked={active}
                        onChange={() => setReason(item.value)}
                        className="mt-0.5 accent-rose-400"
                      />
                      <span>
                        <span className="block text-sm font-medium text-white">
                          {item.label}
                        </span>
                        <span className="mt-0.5 block text-[11px] text-slate-500">
                          {item.hint}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>

            <label className="mt-4 block">
              <span className="flex items-center justify-between text-xs font-medium text-slate-400">
                <span>Details (optional)</span>
                <span>{details.length}/2000</span>
              </span>
              <textarea
                value={details}
                onChange={(event) => setDetails(event.target.value.slice(0, 2000))}
                maxLength={2000}
                rows={3}
                placeholder="What happened? Add context a moderator would need."
                className="mt-1.5 w-full resize-none rounded-xl border border-white/[0.08] bg-black/30 px-3 py-2 text-sm text-white placeholder:text-slate-600 focus:border-rose-400/50 focus:outline-none"
              />
            </label>

            {error && (
              <p className="mt-3 flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-200">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={busy || !reason}
              className="mt-5 flex w-full items-center justify-center gap-2 rounded-xl bg-rose-500 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-rose-400 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Flag className="h-4 w-4" />
              {busy ? "Sending…" : "Send report"}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
