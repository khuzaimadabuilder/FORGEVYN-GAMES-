"use client";
import { confirmDialog } from "@/components/confirm-dialog";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Inbox, Loader, UserRound } from "lucide-react";
import { supabase } from "@/lib/supabase/client";

type RequestRow = {
  conversationId: string;
  username: string;
  displayName: string | null;
  avatarUrl: string | null;
  createdAt: string;
};

export function PendingMessageRequests({ userId }: { userId: string }) {
  const [rows, setRows] = useState<RequestRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!userId) return;

    setLoading(true);
    setError(null);

    const { data, error: rpcError } = await supabase.rpc(
      "conversation_summaries",
    );

    if (rpcError) {
      setError(rpcError.message);
    } else {
      setRows(
        ((data ?? []) as Array<Record<string, unknown>>)
          .filter(
            (row) =>
              row.status === "pending" &&
              typeof row.requested_by === "string" &&
              row.requested_by !== userId,
          )
          .map((row) => ({
            conversationId: String(row.conversation_id),
            username: String(row.peer_username ?? "player"),
            displayName:
              typeof row.peer_display_name === "string"
                ? row.peer_display_name
                : null,
            avatarUrl:
              typeof row.peer_avatar_url === "string"
                ? row.peer_avatar_url
                : null,
            createdAt: String(row.created_at ?? ""),
          })),
      );
    }

    setLoading(false);
  }, [userId]);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

  async function answer(conversationId: string, accept: boolean) {
    if (
      !accept &&
      !await confirmDialog("Decline this message request? The chat will be removed.")
    ) {
      return;
    }

    setBusyId(conversationId);
    setError(null);

    const { error: rpcError } = await supabase.rpc(
      "respond_message_request",
      { p_conversation_id: conversationId, p_accept: accept },
    );

    setBusyId(null);

    if (rpcError) {
      setError(rpcError.message);
    } else {
      setRows((current) =>
        current.filter((row) => row.conversationId !== conversationId),
      );
    }
  }

  if (!userId) return null;

  if (loading) {
    return (
      <div className="mt-6 flex justify-center rounded-2xl border border-white/[0.08] bg-white/[0.03] py-8">
        <Loader className="h-5 w-5 animate-spin text-accent" />
      </div>
    );
  }

  if (rows.length === 0 && !error) return null;

  return (
    <section className="mt-6 rounded-2xl border border-sky-400/20 bg-sky-400/[0.04] p-4">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
        <Inbox className="h-4 w-4 text-sky-300" />
        Message requests
        <span className="rounded-full bg-sky-400/15 px-2 py-0.5 text-[10px] font-semibold text-sky-200">
          {rows.length}
        </span>
      </h2>
      <p className="mt-1 text-xs text-slate-400">
        First messages from people you haven&apos;t clicked. Accept to let them
        chat, or decline to remove it.
      </p>

      {error && (
        <p className="mt-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
          {error}
        </p>
      )}

      {rows.length > 0 && (
        <ul className="mt-3 divide-y divide-white/[0.06]">
          {rows.map((row) => (
            <li
              key={row.conversationId}
              className="flex flex-wrap items-center gap-3 py-3"
            >
              <Link
                href={`/messages/${row.conversationId}`}
                className="flex min-w-0 flex-1 items-center gap-3"
              >
                <span className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/10 bg-black/30 text-slate-500">
                  {row.avatarUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={row.avatarUrl}
                      alt=""
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <UserRound className="h-5 w-5" />
                  )}
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium text-white">
                    {row.displayName ?? row.username}
                  </span>
                  <span className="block truncate text-xs text-slate-500">
                    @{row.username}
                  </span>
                </span>
              </Link>

              <div className="flex shrink-0 gap-1.5">
                <button
                  type="button"
                  onClick={() => void answer(row.conversationId, true)}
                  disabled={busyId === row.conversationId}
                  className="rounded-lg bg-accent px-2.5 py-1.5 text-[11px] font-semibold text-[#04120a] transition hover:brightness-110 disabled:opacity-50"
                >
                  Accept
                </button>
                <button
                  type="button"
                  onClick={() => void answer(row.conversationId, false)}
                  disabled={busyId === row.conversationId}
                  className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-[11px] font-medium text-slate-300 transition hover:text-rose-300 disabled:opacity-50"
                >
                  Decline
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
