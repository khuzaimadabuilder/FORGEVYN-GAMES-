"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Loader, MessageCircle, UserRound } from "lucide-react";
import { useAuth } from "@/components/auth-modal";
import { ChatKeyGate } from "@/components/chat-key-gate";
import { listConversations, type ConversationSummary } from "@/lib/chat/client";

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
            Direct messages are private and end-to-end encrypted.
          </p>
          <button
            type="button"
            onClick={() => openAuthModal("Sign in to open encrypted messages.")}
            className="mt-6 flex h-11 w-full items-center justify-center rounded-xl bg-accent text-sm font-semibold text-[#04120a] transition hover:brightness-110"
          >
            Sign in
          </button>
        </div>
      </div>
    );
  }

  return (
    <ChatKeyGate>
      {() => <ConversationList userId={user.id} />}
    </ChatKeyGate>
  );
}

function ConversationList({ userId }: { userId: string }) {
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const rows = await listConversations(userId);
    setConversations(rows);
    setLoading(false);
  }, [userId]);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

  return (
    <div className="mx-auto w-full max-w-2xl px-4 pb-16 pt-8 sm:px-6">
      <Link
        href="/"
        className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 transition-colors hover:text-accent"
      >
        <ArrowLeft className="h-4 w-4" />
        Back to feed
      </Link>

      <h1 className="mt-5 text-2xl font-semibold tracking-tight text-white sm:text-3xl">
        Messages
      </h1>
      <p className="mt-1 text-sm text-slate-400">
        Private chats with players you have clicked both ways.
      </p>

      {error && (
        <p className="mt-4 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
          {error}
        </p>
      )}

      <div className="mt-6 overflow-hidden rounded-2xl border border-white/[0.08] bg-white/[0.03]">
        {loading ? (
          <div className="flex justify-center py-16">
            <Loader className="h-6 w-6 animate-spin text-accent" />
          </div>
        ) : conversations.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <MessageCircle className="mx-auto h-10 w-10 text-slate-600" />
            <p className="mt-4 text-sm font-medium text-white">No conversations yet</p>
            <p className="mt-1 text-xs text-slate-500">
              Visit a player&apos;s profile, click each other, then send a message.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-white/[0.06]">
            {conversations.map((conversation) => {
              const peer = conversation.peer;

              return (
                <li key={conversation.id}>
                  <Link
                    href={`/messages/${conversation.id}`}
                    className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-white/[0.04]"
                  >
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-white/10 bg-black/30 text-slate-500">
                      {peer?.avatar_url ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={peer.avatar_url}
                          alt=""
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <UserRound className="h-5 w-5" />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-white">
                        {peer?.display_name ?? peer?.username ?? "Unknown player"}
                      </span>
                      <span className="block text-xs text-slate-500">
                        @{peer?.username ?? "unknown"} · End-to-end encrypted
                      </span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
