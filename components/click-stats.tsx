"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ChevronRight, UserRound, X } from "lucide-react";
import {
  getClickConnections,
  type ClickConnections,
} from "@/lib/social/client";

type ListKind = "clicked" | "clicking";

const EMPTY: ClickConnections = { clicked: [], clicking: [] };

export function ClickStats({
  userId,
  incomingLabel = "Clicking you",
}: {
  userId: string;
  incomingLabel?: string;
}) {
  const [connections, setConnections] = useState<ClickConnections>(EMPTY);
  const [open, setOpen] = useState<ListKind | null>(null);

  useEffect(() => {
    if (!open) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(null);
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  useEffect(() => {
    let cancelled = false;

    queueMicrotask(async () => {
      const result = await getClickConnections(userId);
      // Keep the last known counts when the network hiccups.
      if (!cancelled && result) setConnections(result);
    });

    return () => {
      cancelled = true;
    };
  }, [userId]);

  const rows = open ? connections[open] : [];
  const label = open === "clicked" ? "Clicked" : incomingLabel;

  return (
    <>
      <div className="flex items-center gap-5 text-sm">
        <button
          type="button"
          onClick={() => setOpen("clicked")}
          className="group text-left"
        >
          <strong className="block text-base font-semibold text-white transition-colors group-hover:text-accent">
            {connections.clicked.length}
          </strong>
          <span className="flex items-center gap-0.5 text-xs text-slate-500 transition-colors group-hover:text-accent">
            Clicked
            <ChevronRight className="h-3 w-3 transition-transform group-hover:translate-x-0.5" />
          </span>
        </button>
        <button
          type="button"
          onClick={() => setOpen("clicking")}
          className="group text-left"
        >
          <strong className="block text-base font-semibold text-white transition-colors group-hover:text-accent">
            {connections.clicking.length}
          </strong>
          <span className="flex items-center gap-0.5 text-xs text-slate-500 transition-colors group-hover:text-accent">
            {incomingLabel}
            <ChevronRight className="h-3 w-3 transition-transform group-hover:translate-x-0.5" />
          </span>
        </button>
      </div>

      {open && (
        <div
          className="animate-fade-in fixed inset-0 z-[120] flex items-end justify-center bg-black/80 backdrop-blur-sm sm:items-center sm:p-4"
          onClick={() => setOpen(null)}
          role="dialog"
          aria-modal="true"
          aria-label={label}
        >
          <div
            className="animate-slide-up max-h-[80dvh] w-full max-w-md overflow-y-auto rounded-t-3xl border border-white/10 bg-[#0b1424] p-5 shadow-2xl sm:animate-pop sm:rounded-3xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-base font-semibold text-white">{label}</h2>
              <button
                type="button"
                onClick={() => setOpen(null)}
                aria-label="Close"
                className="rounded-lg p-2 text-slate-400 transition-colors hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {rows.length === 0 ? (
              <p className="py-8 text-center text-sm text-slate-500">
                {open === "clicked"
                  ? "You haven't clicked anyone yet."
                  : "No one has clicked you yet."}
              </p>
            ) : (
              <ul className="mt-3 divide-y divide-white/[0.06]">
                {rows.map((row) => (
                  <li key={row.id}>
                    <Link
                      href={`/profile/${row.username}`}
                      onClick={() => setOpen(null)}
                      className="flex items-center gap-3 py-3 transition-colors hover:text-accent"
                    >
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/10 bg-black/30 text-slate-500">
                        {row.avatar_url ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={row.avatar_url}
                            alt=""
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <UserRound className="h-5 w-5" />
                        )}
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium text-white">
                          {row.display_name ?? row.username}
                        </span>
                        <span className="block truncate text-xs text-slate-500">
                          @{row.username}
                        </span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </>
  );
}
