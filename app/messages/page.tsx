"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  BellOff,
  Loader,
  MessageCircle,
  MoreHorizontal,
  Pin,
  Search,
  Trash2,
  UserRound,
} from "lucide-react";
import { useAuth } from "@/components/auth-modal";
import { useConfirm } from "@/components/confirm-dialog";
import { useToast } from "@/components/toast";
import { supabase } from "@/lib/supabase/client";
import {
  deleteConversationForMe,
  getMyConversationSettings,
  listConversations,
  respondMessageRequest,
  setConversationMuted,
  setConversationPinned,
  type ConversationSummary,
} from "@/lib/chat/client";
import { useDismissableMenu } from "@/lib/use-dismissable-menu";

type InboxRow = {
  id: string;
  peerId: string | null;
  username: string;
  displayName: string | null;
  avatarUrl: string | null;
  lastMessageAt: string | null;
  unread: number;
  createdAt: string;
  status: string;
  requestedBy: string | null;
  pinnedAt: string | null;
  mutedAt: string | null;
};

function formatWhen(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";

  const diff = Date.now() - date.getTime();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;

  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
  }).format(date);
}

function fromSummary(row: Record<string, unknown>): InboxRow {
  return {
    id: String(row.conversation_id),
    peerId: typeof row.peer_id === "string" ? row.peer_id : null,
    username: String(row.peer_username ?? "player"),
    displayName:
      typeof row.peer_display_name === "string" ? row.peer_display_name : null,
    avatarUrl:
      typeof row.peer_avatar_url === "string" ? row.peer_avatar_url : null,
    lastMessageAt:
      typeof row.last_message_at === "string" ? row.last_message_at : null,
    unread: Number(row.unread_count ?? 0),
    createdAt: String(row.created_at ?? new Date().toISOString()),
    status: String(row.status ?? "accepted"),
    requestedBy:
      typeof row.requested_by === "string" ? row.requested_by : null,
    pinnedAt: null,
    mutedAt: null,
  };
}

function fromConversation(row: ConversationSummary): InboxRow {
  return {
    id: row.id,
    peerId: row.peer?.id ?? null,
    username: row.peer?.username ?? "player",
    displayName: row.peer?.display_name ?? null,
    avatarUrl: row.peer?.avatar_url ?? null,
    lastMessageAt: null,
    unread: 0,
    createdAt: row.created_at,
    status: row.status,
    requestedBy: row.requestedBy,
    pinnedAt: null,
    mutedAt: null,
  };
}

export default function MessagesPage() {
  const { user, loading, openAuthModal } = useAuth();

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
            <MessageCircle className="h-6 w-6" />
          </span>
          <h1 className="text-xl font-semibold text-white">
            Sign in to see messages
          </h1>
          <p className="mt-2 text-sm text-slate-400">
            Direct messages are private.
          </p>
          <button
            type="button"
            onClick={() => openAuthModal("Sign in to open your messages.")}
            className="mt-6 flex h-11 w-full items-center justify-center rounded-xl bg-accent text-sm font-semibold text-[#04120a] transition hover:brightness-110"
          >
            Sign in
          </button>
        </div>
      </div>
    );
  }

  return <Inbox userId={user.id} />;
}

function Inbox({ userId }: { userId: string }) {
  const { showToast } = useToast();
  const confirm = useConfirm();
  const [rows, setRows] = useState<InboxRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [menuId, setMenuId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const longPressRef = useRef<number | null>(null);

  useDismissableMenu(Boolean(menuId), () => setMenuId(null), menuRef);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);

    const summary = await supabase.rpc("conversation_summaries");

    const nextRows =
      !summary.error && Array.isArray(summary.data)
        ? summary.data.map((row) => fromSummary(row as Record<string, unknown>))
        : (await listConversations(userId)).map(fromConversation);

    const settings = await getMyConversationSettings();
    const decorated = nextRows.map((row) => ({
      ...row,
      pinnedAt: settings[row.id]?.pinnedAt ?? null,
      mutedAt: settings[row.id]?.mutedAt ?? null,
    }));

    decorated.sort((a, b) => {
      if (Boolean(a.pinnedAt) !== Boolean(b.pinnedAt)) {
        return a.pinnedAt ? -1 : 1;
      }
      return (
        new Date(b.lastMessageAt ?? b.createdAt).getTime() -
        new Date(a.lastMessageAt ?? a.createdAt).getTime()
      );
    });

    setRows(decorated);

    // Opening the inbox clears its unread badges and the sidebar count.
    const unreadRows = nextRows.filter((row) => row.unread > 0);
    if (unreadRows.length > 0) {
      await Promise.all(
        unreadRows.map((row) =>
          supabase.rpc("mark_conversation_read", {
            p_conversation_id: row.id,
          }),
        ),
      );

      setRows((current) =>
        current.map((row) => ({ ...row, unread: 0 })),
      );
      window.dispatchEvent(new Event("forgevyn:unread"));
    }

    setLoading(false);
  }, [userId]);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

  const term = filter.trim().toLowerCase();
  const visible = term
    ? rows.filter(
        (row) =>
          row.username.toLowerCase().includes(term) ||
          (row.displayName ?? "").toLowerCase().includes(term),
      )
    : rows;

  const requests = visible.filter((row) => row.status === "pending");
  const chats = visible.filter((row) => row.status !== "pending");

  async function answerRequest(row: InboxRow, accept: boolean) {
    if (
      !accept &&
      !(await confirm({
        title: "Decline request?",
        message: `Decline @${row.username}'s message request? The chat will be removed.`,
        confirmLabel: "Decline",
        tone: "danger",
      }))
    ) {
      return;
    }

    await respondMessageRequest(row.id, accept);
    await load();
    window.dispatchEvent(new Event("forgevyn:unread"));
  }

  async function togglePin(row: InboxRow) {
    setMenuId(null);
    setBusyId(row.id);

    const error = await setConversationPinned(row.id, !row.pinnedAt);
    if (error) {
      showToast("Could not update this chat.", "error");
    } else {
      showToast(row.pinnedAt ? "Chat unpinned." : "Chat pinned.", "success");
      await load();
    }

    setBusyId(null);
  }

  async function toggleMute(row: InboxRow) {
    setMenuId(null);
    setBusyId(row.id);

    const error = await setConversationMuted(row.id, !row.mutedAt);
    if (error) {
      showToast("Could not update this chat.", "error");
    } else {
      showToast(row.mutedAt ? "Chat unmuted." : "Chat muted.", "success");
      await load();
    }

    setBusyId(null);
  }

  async function removeChat(row: InboxRow) {
    setMenuId(null);
    if (
      !(await confirm({
        title: "Delete chat?",
        message: `Delete this chat for you? @${row.username} keeps theirs.`,
        confirmLabel: "Delete",
        tone: "danger",
      }))
    ) {
      return;
    }

    setBusyId(row.id);
    const error = await deleteConversationForMe(row.id);
    if (error) {
      showToast("Could not delete this chat.", "error");
    } else {
      showToast("Chat deleted.", "success");
      await load();
      window.dispatchEvent(new Event("forgevyn:unread"));
    }
    setBusyId(null);
  }

  function startLongPress(row: InboxRow) {
    if (longPressRef.current !== null) window.clearTimeout(longPressRef.current);
    longPressRef.current = window.setTimeout(() => {
      setMenuId(row.id);
      longPressRef.current = null;
    }, 450);
  }

  function cancelLongPress() {
    if (longPressRef.current !== null) {
      window.clearTimeout(longPressRef.current);
      longPressRef.current = null;
    }
  }

  return (
    <div className="mx-auto w-full max-w-2xl px-4 pb-16 pt-6 sm:px-6">
      <Link
        href="/"
        className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 transition-colors hover:text-accent"
      >
        <ArrowLeft className="h-4 w-4" />
        Back to feed
      </Link>

      <div className="mt-4 flex items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-white sm:text-3xl">
            Messages
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Your chats and message requests.
          </p>
        </div>
      </div>

      <div className="relative mt-5">
        <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
        <input
          type="search"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder="Search conversations"
          aria-label="Search conversations"
          className="h-11 w-full rounded-xl border border-white/[0.08] bg-white/[0.04] pl-10 pr-4 text-sm text-white placeholder:text-slate-500 focus:border-accent/50 focus:outline-none focus:ring-2 focus:ring-accent/30"
        />
      </div>

      {error && (
        <p className="mt-4 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
          {error}
        </p>
      )}

      <div className="mt-5 space-y-5">
        {loading ? (
          <div className="overflow-hidden rounded-2xl border border-white/[0.08] bg-white/[0.03]">
            <div className="divide-y divide-white/[0.06]">
              {Array.from({ length: 4 }, (_, index) => (
                <div key={index} className="flex items-center gap-3 px-4 py-4">
                  <div className="skeleton-shimmer h-11 w-11 rounded-full" />
                  <div className="flex-1 space-y-2">
                    <div className="skeleton-shimmer h-3 w-32 rounded" />
                    <div className="skeleton-shimmer h-3 w-48 rounded" />
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <>
            {requests.length > 0 && (
              <section>
                <h2 className="text-xs font-semibold uppercase tracking-[0.14em] text-slate-500">
                  Message requests
                </h2>
                <ul className="mt-2 divide-y divide-white/[0.06] overflow-hidden rounded-2xl border border-white/[0.08] bg-white/[0.03]">
                  {requests.map((row) => (
                    <li
                      key={row.id}
                      className="flex items-center gap-2 px-4 py-3.5"
                    >
                      <Link
                        href={`/messages/${row.id}`}
                        className="flex min-w-0 flex-1 items-center gap-3"
                      >
                        <span className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/10 bg-black/30 text-slate-500">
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
                            @{row.username} ·{" "}
                            {row.requestedBy === userId
                              ? "Request sent"
                              : "Wants to message you"}
                          </span>
                        </span>
                      </Link>

                      {row.requestedBy !== userId && (
                        <div className="flex shrink-0 gap-1.5">
                          <button
                            type="button"
                            onClick={() => void answerRequest(row, true)}
                            className="rounded-lg bg-accent px-2.5 py-1.5 text-[11px] font-semibold text-[#04120a] transition hover:brightness-110"
                          >
                            Accept
                          </button>
                          <button
                            type="button"
                            onClick={() => void answerRequest(row, false)}
                            className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-[11px] font-medium text-slate-300 transition hover:text-rose-300"
                          >
                            Decline
                          </button>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {(chats.length > 0 || requests.length === 0) && (
              <div className="rounded-2xl border border-white/[0.08] bg-white/[0.03]">
                {chats.length === 0 ? (
                  <div className="px-6 py-14 text-center">
                    <MessageCircle className="mx-auto h-10 w-10 text-slate-600" />
                    <p className="mt-4 text-sm font-medium text-white">
                      {term ? "No conversations match" : "No conversations yet"}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      {term
                        ? "Try a different name."
                        : "Open a player's profile and send a message."}
                    </p>
                  </div>
                ) : (
                  <ul className="divide-y divide-white/[0.06]">
                    {chats.map((row) => (
                      <li
                        key={row.id}
                        className="group relative select-none"
                        style={{ WebkitTouchCallout: "none" }}
                        onContextMenu={(event) => {
                          event.preventDefault();
                          cancelLongPress();
                          setMenuId(row.id);
                        }}
                        onTouchStart={() => startLongPress(row)}
                        onTouchEnd={cancelLongPress}
                        onTouchMove={cancelLongPress}
                      >
                        <Link
                          href={`/messages/${row.id}`}
                          className="flex items-center gap-3 py-3.5 pl-4 pr-12 transition-colors hover:bg-white/[0.04]"
                        >
                          <span className="relative flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/10 bg-black/30 text-slate-500">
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
                            {row.unread > 0 && !row.mutedAt && (
                              <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[9px] font-bold text-[#04120a]">
                                {row.unread > 9 ? "9+" : row.unread}
                              </span>
                            )}
                          </span>

                          <span className="min-w-0 flex-1">
                            <span className="flex items-center justify-between gap-2">
                              <span className="flex min-w-0 items-center gap-1.5">
                                {row.pinnedAt && (
                                  <Pin className="h-3 w-3 shrink-0 text-accent" />
                                )}
                                {row.mutedAt && (
                                  <BellOff className="h-3 w-3 shrink-0 text-slate-500" />
                                )}
                                <span className="truncate text-sm font-medium text-white">
                                  {row.displayName ?? row.username}
                                </span>
                              </span>
                              <span className="shrink-0 text-[10px] text-slate-500">
                                {formatWhen(row.lastMessageAt ?? row.createdAt)}
                              </span>
                            </span>
                            <span className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-500">
                              <span className="truncate">@{row.username}</span>
                              <span aria-hidden="true">·</span>
                              <span className="truncate">
                                {row.lastMessageAt ? "New message" : "Say hi"}
                              </span>
                            </span>
                          </span>
                        </Link>

                        <button
                          type="button"
                          aria-label={`Options for ${row.username}`}
                          onClick={() => setMenuId(menuId === row.id ? null : row.id)}
                          className="absolute right-2 top-3.5 rounded-lg p-1.5 text-slate-400 opacity-0 transition-colors hover:bg-white/10 hover:text-white focus-visible:opacity-100 group-hover:opacity-100"
                        >
                          <MoreHorizontal className="h-4 w-4" />
                        </button>

                        {menuId === row.id && (
                          <div
                            ref={menuRef}
                            className="animate-pop absolute right-2 top-12 z-30 w-44 overflow-hidden rounded-xl border border-white/10 bg-[#0b1424] shadow-xl"
                          >
                            <button
                              type="button"
                              disabled={busyId === row.id}
                              onClick={() => void togglePin(row)}
                              className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-xs font-medium text-slate-200 transition-colors hover:bg-white/5 hover:text-accent disabled:opacity-50"
                            >
                              <Pin className="h-3.5 w-3.5" />
                              {row.pinnedAt ? "Unpin" : "Pin"}
                            </button>
                            <button
                              type="button"
                              disabled={busyId === row.id}
                              onClick={() => void toggleMute(row)}
                              className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-xs font-medium text-slate-200 transition-colors hover:bg-white/5 hover:text-accent disabled:opacity-50"
                            >
                              <BellOff className="h-3.5 w-3.5" />
                              {row.mutedAt ? "Unmute" : "Mute"}
                            </button>
                            <button
                              type="button"
                              disabled={busyId === row.id}
                              onClick={() => void removeChat(row)}
                              className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-xs font-medium text-rose-300 transition-colors hover:bg-rose-500/10 disabled:opacity-50"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              Delete
                            </button>
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
