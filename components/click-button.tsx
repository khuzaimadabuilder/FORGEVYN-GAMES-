"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Check, UserPlus } from "lucide-react";
import { useAuth } from "@/components/auth-modal";
import { getSocialState, toggleClick, type SocialState } from "@/lib/social/client";

const EMPTY: SocialState = {
  clicked: false,
  clickedYou: false,
  clickCount: 0,
  clickedByCount: 0,
  blockedByMe: false,
  blockedMe: false,
};

export function ClickButton({
  targetId,
  compact = false,
  showCounts = true,
  onChange,
}: {
  targetId: string;
  compact?: boolean;
  showCounts?: boolean;
  onChange?: (state: SocialState) => void;
}) {
  const { user, openAuthModal } = useAuth();
  const [state, setState] = useState<SocialState>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Parents often pass an inline callback. Keep it in a ref so the refresh
  // effect below only depends on the target id and cannot re-run forever.
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  const refresh = useCallback(async () => {
    // Counts are public; signed-out visitors still see them. Only the
    // click action itself requires sign-in.
    const next = await getSocialState(targetId);
    if (!next) return;
    setState(next);
    onChangeRef.current?.(next);
  }, [targetId]);

  useEffect(() => {
    queueMicrotask(() => {
      void refresh();
    });
  }, [refresh]);

  if (user?.id === targetId) return null;

  const blocked = state.blockedByMe || state.blockedMe;
  const label = blocked
    ? "Blocked"
    : state.clicked
      ? "Clicked"
      : state.clickedYou
        ? "Click Back"
        : "Click";

  async function handleClick() {
    if (!user) {
      openAuthModal("Sign in to click other players.");
      return;
    }

    if (busy || blocked) return;
    setBusy(true);
    setError(null);

    const result = await toggleClick(targetId);
    if (result.clicked === null) {
      setError(result.error ?? "Couldn't update that click. Please try again.");
    } else {
      await refresh();
    }

    setBusy(false);
  }

  return (
    <div className={compact ? "inline-flex flex-col items-center gap-1" : ""}>
      <button
        type="button"
        onClick={handleClick}
        disabled={busy}
        aria-pressed={state.clicked}
        className={
          compact
            ? `inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium backdrop-blur transition-colors disabled:opacity-50 ${
                state.clicked
                  ? "border-accent/50 bg-accent/20 text-accent"
                  : state.clickedYou
                    ? "border-sky-400/40 bg-sky-400/10 text-sky-200"
                    : "border-white/15 bg-black/40 text-white/90 hover:border-accent/40 hover:text-accent"
              }`
            : `inline-flex h-10 items-center justify-center gap-2 rounded-xl border px-4 text-sm font-medium transition-colors disabled:cursor-wait disabled:opacity-50 ${
                state.clicked
                  ? "border-accent/50 bg-accent/15 text-accent"
                  : state.clickedYou
                    ? "border-sky-400/40 bg-sky-400/10 text-sky-200 hover:bg-sky-400/20"
                    : "border-white/10 bg-white/5 text-slate-200 hover:border-accent/40 hover:text-accent"
              }`
        }
      >
        {state.clicked ? (
          <Check className="h-3.5 w-3.5" aria-hidden="true" />
        ) : (
          <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
        )}
        {busy ? "…" : label}
      </button>

      {showCounts && (
        <span
          className={
            compact
              ? "text-[10px] text-white/70"
              : "mt-1.5 block text-xs text-slate-500"
          }
        >
          {state.clickCount} clicked · {state.clickedByCount} clicked by
        </span>
      )}

      {error && !compact && (
        <span className="mt-1 text-xs text-rose-300">{error}</span>
      )}
    </div>
  );
}
