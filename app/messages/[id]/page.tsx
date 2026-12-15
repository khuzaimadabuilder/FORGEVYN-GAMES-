"use client";

import {
  Fragment,
  useCallback,
  useEffect,
  Suspense,
  useId,
  useRef,
  useState,
  type FormEvent,
} from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ArrowDown,
  ArrowLeft,
  Loader,
  MessageCircle,
  Search,
  Send,
  UserRound,
} from "lucide-react";
import { useAuth } from "@/components/auth-modal";
import { supabase } from "@/lib/supabase/client";
import { useChatIdentity } from "@/lib/chat/use-chat-identity";
import {
  getMessages,
  getOtherPeer,
  getPublicKey,
  sendMessage,
  type ChatPeer,
  type MessageRow,
} from "@/lib/chat/client";
import { decryptMessage, deriveSharedKey, encryptMessage } from "@/lib/chat/crypto";

export default function ChatThreadPage() {
  return (
    <Suspense
      fallback={
        <div className="flex flex-1 items-center justify-center py-24">
          <Loader className="h-6 w-6 animate-spin text-accent" />
        </div>
      }
    >
      <ChatThreadContent />
    </Suspense>
  );
}

function ChatThreadContent() {
  const params = useParams<{ id: string }>();
  const { user, loading, openAuthModal } = useAuth();
  const conversationId = params?.id ?? "";

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center py-24">
        <Loader className="h-6 w-6 animate-spin text-accent" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="flex flex-1 items-center justify-center px-4 pb-16 text-center">
        <div className="w-full max-w-md rounded-2xl border border-white/[0.06] bg-white/[0.03] p-8">
          <h1 className="text-xl font-semibold text-white">Sign in to chat</h1>
          <button
            type="button"
            onClick={() => openAuthModal("Sign in to open encrypted messages.")}
            className="mt-6 flex h-11 w-full items-center justify-center rounded-xl bg-accent text-sm font-semibold text-[#04120a]"
          >
            Sign in
          </button>
        </div>
      </div>
    );
  }

  return (
    <ChatThread
      conversationId={conversationId}
      userId={user.id}
    />
  );
}

function ChatThread({
  conversationId,
  userId,
}: {
  conversationId: string;
  userId: string;
}) {
  const channelId = useId();
  const {
    privateKey,
    loading: keyLoading,
    error: keyError,
  } = useChatIdentity(userId);
  const [peer, setPeer] = useState<ChatPeer | null>(null);
  const [sharedKey, setSharedKey] = useState<CryptoKey | null>(null);
  const [peerKeyMissing, setPeerKeyMissing] = useState(false);
  const [messages, setMessages] = useState<MessageRow[]>([]);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [search, setSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [showJump, setShowJump] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const atBottomRef = useRef(true);

  const markRead = useCallback(() => {
    void supabase.rpc("mark_conversation_read", {
      p_conversation_id: conversationId,
    });
  }, [conversationId]);

  const load = useCallback(async () => {
    if (!privateKey) return;

    setLoading(true);
    setError(null);

    const [other, rows] = await Promise.all([
      getOtherPeer(conversationId, userId),
      getMessages(conversationId),
    ]);

    setPeer(other);
    setMessages(rows);
    setPeerKeyMissing(false);
    markRead();

    if (other) {
      const { publicKey, error: keyLookupError } = await getPublicKey(other.id);

      if (keyLookupError) {
        setError("Couldn't reach chat encryption right now. Try reloading.");
      } else if (!publicKey) {
        // The conversation exists; their key is created the next time they
        // sign in, so this is a waiting state rather than an error.
        setPeerKeyMissing(true);
      } else {
        try {
          setSharedKey(await deriveSharedKey(privateKey, publicKey));
        } catch {
          setError("Could not establish the encrypted channel with this player.");
        }
      }
    }

    setLoading(false);
  }, [conversationId, userId, privateKey, markRead]);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

  // Unique channel name: the gate/thread can both mount and Supabase pools by topic.
  useEffect(() => {
    let channel: ReturnType<typeof supabase.channel> | null = null;

    try {
      channel = supabase
        .channel(`chat:${conversationId}:${channelId}`)
        .on(
          "postgres_changes",
          {
            event: "INSERT",
            schema: "public",
            table: "messages",
            filter: `conversation_id=eq.${conversationId}`,
          },
          (payload) => {
            const row = payload.new as MessageRow;
            setMessages((current) =>
              current.some((item) => item.id === row.id) ? current : [...current, row],
            );
            if (atBottomRef.current && row.sender_id !== userId) markRead();
          },
        )
        .subscribe();
    } catch {
      channel = null;
    }

    return () => {
      if (channel) void supabase.removeChannel(channel);
    };
  }, [conversationId, channelId, markRead, userId]);

  useEffect(() => {
    if (atBottomRef.current) {
      bottomRef.current?.scrollIntoView({ block: "end" });
    }
  }, [messages.length]);

  function handleListScroll() {
    const element = listRef.current;
    if (!element) return;

    const distance =
      element.scrollHeight - element.scrollTop - element.clientHeight;
    atBottomRef.current = distance < 80;
    setShowJump(distance > 240);
  }

  function resizeComposer() {
    const element = composerRef.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 120)}px`;
  }

  // Decryption is async, so resolve texts into state as messages/key arrive.
  const [texts, setTexts] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!sharedKey || messages.length === 0) return;

    let cancelled = false;

    async function resolve() {
      const entries = await Promise.all(
        messages.map(async (message) => {
          try {
            const plain = await decryptMessage(sharedKey!, {
              ciphertext: message.ciphertext,
              iv: message.iv,
            });
            return [message.id, plain] as const;
          } catch {
            return [message.id, "[unreadable message]"] as const;
          }
        }),
      );

      if (!cancelled) {
        setTexts(Object.fromEntries(entries));
      }
    }

    void resolve();
    return () => {
      cancelled = true;
    };
  }, [messages, sharedKey]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const text = draft.trim();

    if (!text || !sharedKey || !peer || sending) return;

    setSending(true);
    setError(null);

    try {
      const payload = await encryptMessage(sharedKey, text);
      const sendError = await sendMessage({
        conversationId,
        senderId: userId,
        payload,
      });

      if (sendError) {
        setError(sendError);
      } else {
        setDraft("");
        if (composerRef.current) composerRef.current.style.height = "auto";
      }
    } catch {
      setError("Could not encrypt that message.");
    } finally {
      setSending(false);
    }
  }

  const searchTerm = search.trim().toLowerCase();
  const visibleMessages = searchTerm
    ? messages.filter((message) =>
        (texts[message.id] ?? "").toLowerCase().includes(searchTerm),
      )
    : messages;

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col px-4 pb-4 pt-6 sm:px-6">
      <Link
        href="/messages"
        className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 transition-colors hover:text-accent"
      >
        <ArrowLeft className="h-4 w-4" />
        All messages
      </Link>

      <div className="mt-4 flex items-center gap-3 border-b border-white/[0.06] pb-4">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-white/10 bg-black/30 text-slate-500">
          {peer?.avatar_url ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={peer.avatar_url} alt="" className="h-full w-full object-cover" />
          ) : (
            <UserRound className="h-5 w-5" />
          )}
        </span>
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-white">
            {peer?.display_name ?? peer?.username ?? "Conversation"}
          </p>
          <p className="text-xs text-accent">End-to-end encrypted</p>
        </div>
        <button
          type="button"
          onClick={() => setSearchOpen((value) => !value)}
          aria-label="Search in this chat"
          aria-expanded={searchOpen}
          className="ml-auto rounded-lg p-2 text-slate-400 transition-colors hover:bg-white/10 hover:text-white"
        >
          <Search className="h-4 w-4" />
        </button>
      </div>

      {searchOpen && (
        <div className="animate-fade-in relative mt-3">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search in this chat"
            aria-label="Search in this chat"
            autoFocus
            className="h-10 w-full rounded-xl border border-white/[0.08] bg-white/[0.04] pl-9 pr-3 text-sm text-white placeholder:text-slate-500 focus:border-accent/50 focus:outline-none focus:ring-2 focus:ring-accent/30"
          />
        </div>
      )}

      {(error || keyError) && (
        <p className="mt-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
          {error ?? keyError}
        </p>
      )}

      {peerKeyMissing && (
        <div className="mt-3 rounded-xl border border-white/10 bg-white/[0.04] p-4 text-xs leading-5 text-slate-400">
          <p className="font-medium text-white">Chat created</p>
          <p className="mt-1">
            Waiting for @{peer?.username ?? "them"} to open ForgeVyn chat. Their
            key is created automatically the next time they sign in, then this
            conversation unlocks.
          </p>
          <button
            type="button"
            onClick={() => void load()}
            className="mt-2 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 font-medium text-slate-200 transition-colors hover:text-accent"
          >
            Check again
          </button>
        </div>
      )}

      <div className="relative mt-2 min-h-0 flex-1">
        <div
          ref={listRef}
          onScroll={handleListScroll}
          className="h-full space-y-2 overflow-y-auto py-4"
        >
          {keyLoading || loading ? (
            <div className="space-y-3 py-4">
              {Array.from({ length: 4 }, (_, index) => (
                <div
                  key={index}
                  className={`skeleton-shimmer h-9 rounded-2xl ${
                    index % 2 === 0 ? "ml-auto w-2/3" : "w-1/2"
                  }`}
                />
              ))}
            </div>
          ) : !privateKey ? (
            <div className="py-12 text-center">
              <MessageCircle className="mx-auto h-8 w-8 text-slate-600" />
              <p className="mt-3 text-sm text-white">Chat is unavailable right now</p>
              <p className="mt-1 text-xs text-slate-500">
                Reload the page to reconnect.
              </p>
            </div>
          ) : messages.length === 0 ? (
            <div className="py-12 text-center">
              <MessageCircle className="mx-auto h-8 w-8 text-slate-600" />
              <p className="mt-3 text-sm text-white">No messages yet</p>
              <p className="mt-1 text-xs text-slate-500">
                {peerKeyMissing
                  ? "This chat unlocks automatically once they open ForgeVyn."
                  : `Say hi — only you and ${peer?.display_name ?? "them"} can read this.`}
              </p>
            </div>
          ) : visibleMessages.length === 0 ? (
            <div className="py-12 text-center text-sm text-slate-500">
              No messages match “{search}”.
            </div>
          ) : (
            visibleMessages.map((message, index) => {
              const previous = visibleMessages[index - 1];
              const showDay =
                !previous ||
                new Date(previous.created_at).toDateString() !==
                  new Date(message.created_at).toDateString();

              return (
                <Fragment key={message.id}>
                  {showDay && (
                    <div className="py-2 text-center text-[10px] font-medium uppercase tracking-wide text-slate-500">
                      {dayLabel(message.created_at)}
                    </div>
                  )}
                  <div
                    className={`animate-fade-in flex ${
                      message.sender_id === userId
                        ? "justify-end"
                        : "justify-start"
                    }`}
                  >
                    <div
                      className={`max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2 text-sm ${
                        message.sender_id === userId
                          ? "rounded-br-md bg-accent text-[#04120a]"
                          : "rounded-bl-md border border-white/[0.08] bg-white/[0.05] text-slate-100"
                      }`}
                    >
                      {texts[message.id] ?? "Decrypting…"}
                    </div>
                  </div>
                </Fragment>
              );
            })
          )}
          <div ref={bottomRef} />
        </div>

        {showJump && (
          <button
            type="button"
            onClick={() => {
              listRef.current?.scrollTo({
                top: listRef.current.scrollHeight,
                behavior: "smooth",
              });
            }}
            aria-label="Jump to latest messages"
            className="animate-pop absolute bottom-3 right-3 flex h-9 w-9 items-center justify-center rounded-full border border-white/10 bg-[#0b1220]/95 text-white shadow-xl backdrop-blur transition-colors hover:text-accent"
          >
            <ArrowDown className="h-4 w-4" />
          </button>
        )}
      </div>

      <form
        onSubmit={handleSubmit}
        className="flex items-end gap-2 border-t border-white/[0.06] pt-3"
      >
        <textarea
          ref={composerRef}
          rows={1}
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            resizeComposer();
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
          maxLength={2000}
          placeholder={
            sharedKey
              ? "Write a message…"
              : peerKeyMissing
                ? "Waiting for them to join chat…"
                : "Chat is loading…"
          }
          disabled={!sharedKey || sending}
          className="min-h-11 max-h-[120px] min-w-0 flex-1 resize-none rounded-xl border border-white/[0.08] bg-black/30 px-4 py-3 text-sm text-white placeholder:text-slate-600 focus:border-accent/50 focus:outline-none focus:ring-2 focus:ring-accent/30 disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={!sharedKey || sending || !draft.trim()}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-accent text-[#04120a] transition hover:brightness-110 active:scale-95 disabled:cursor-not-allowed disabled:opacity-40"
          aria-label="Send message"
        >
          <Send className="h-4 w-4" />
        </button>
      </form>
    </div>
  );
}

function dayLabel(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";

  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);

  if (date.toDateString() === today.toDateString()) return "Today";
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";

  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: date.getFullYear() === today.getFullYear() ? undefined : "numeric",
  }).format(date);
}
