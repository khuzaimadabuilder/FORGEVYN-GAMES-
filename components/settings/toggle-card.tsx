"use client";

import type { ReactNode } from "react";

/**
 * The settings switch card used by Privacy, Messaging and any future toggle.
 * Same markup as the original inline cards, so the look is unchanged.
 */
export function ToggleCard({
  icon,
  title,
  description,
  checked,
  disabled,
  onToggle,
  leftLabel,
  rightLabel,
  ariaLabel,
}: {
  icon: ReactNode;
  title: ReactNode;
  description: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onToggle: () => void;
  leftLabel?: string;
  rightLabel?: string;
  ariaLabel: string;
}) {
  return (
    <section className="mt-4 rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
            {icon}
            {title}
          </h2>
          <p className="mt-1 max-w-md text-xs leading-5 text-slate-500">
            {description}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {leftLabel && (
            <span
              className={`text-[11px] font-medium ${
                checked ? "text-slate-500" : "text-white"
              }`}
            >
              {leftLabel}
            </span>
          )}
          <button
            type="button"
            role="switch"
            aria-checked={checked}
            aria-label={ariaLabel}
            onClick={onToggle}
            disabled={disabled}
            className={`relative h-7 w-12 shrink-0 rounded-full transition-colors disabled:opacity-50 ${
              checked ? "bg-accent" : "bg-white/15"
            }`}
          >
            <span
              className={`absolute top-1 h-5 w-5 rounded-full bg-white transition-all ${
                checked ? "left-6" : "left-1"
              }`}
            />
          </button>
          {rightLabel && (
            <span
              className={`text-[11px] font-medium ${
                checked ? "text-accent" : "text-slate-500"
              }`}
            >
              {rightLabel}
            </span>
          )}
        </div>
      </div>
    </section>
  );
}
