"use client";

import { useEffect, useState } from "react";
import { Check, ChevronRight, Sparkles, X } from "lucide-react";

export type CompletenessItem = {
  label: string;
  done: boolean;
  href?: string;
};

export function ProfileCompleteness({
  items,
  storageKey,
}: {
  items: CompletenessItem[];
  storageKey: string;
}) {
  const [dismissed, setDismissed] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    queueMicrotask(() => {
      try {
        setDismissed(window.localStorage.getItem(storageKey) === "1");
      } catch {
        // Storage can be unavailable.
      }
      setLoaded(true);
    });
  }, [storageKey]);

  const done = items.filter((item) => item.done).length;
  const percent = items.length
    ? Math.round((done / items.length) * 100)
    : 100;

  if (!loaded || dismissed || done === items.length || items.length === 0) {
    return null;
  }

  function dismiss() {
    setDismissed(true);
    try {
      window.localStorage.setItem(storageKey, "1");
    } catch {
      // Storage can be unavailable.
    }
  }

  return (
    <section className="animate-slide-up mt-4 rounded-2xl border border-accent/20 bg-accent/[0.05] p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent/15 text-accent">
            <Sparkles className="h-4 w-4" />
          </span>
          <div>
            <h2 className="text-sm font-semibold text-white">
              Finish your profile
            </h2>
            <p className="text-[11px] text-slate-500">
              {done} of {items.length} done
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Dismiss profile checklist"
          className="rounded-lg p-1.5 text-slate-500 transition-colors hover:bg-white/10 hover:text-white"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-white/10">
        <div
          className="h-full rounded-full bg-accent transition-[width] duration-500"
          style={{ width: `${Math.max(4, percent)}%` }}
        />
      </div>

      <ul className="mt-3 grid gap-1.5 sm:grid-cols-2">
        {items.map((item) => (
          <li key={item.label}>
            <a
              href={item.href ?? "#"}
              onClick={item.href ? undefined : (event) => event.preventDefault()}
              className={`flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs transition-colors ${
                item.done
                  ? "text-slate-500"
                  : "text-slate-300 hover:bg-white/5 hover:text-white"
              }`}
            >
              <span
                className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                  item.done
                    ? "border-accent/40 bg-accent/20 text-accent"
                    : "border-white/15 text-transparent"
                }`}
              >
                <Check className="h-2.5 w-2.5" />
              </span>
              <span className={item.done ? "line-through" : ""}>
                {item.label}
              </span>
              {!item.done && item.href && (
                <ChevronRight className="ml-auto h-3 w-3 text-slate-500" />
              )}
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
