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
import { useParams, useRouter } from "next/navigation";
import {
  ArrowDown,
  ArrowLeft,
  Flag,
  Loader,
  MessageCircle,
  MoreHorizontal,
  Search,
  Send,
  ShieldBan,
  Trash2,
  UserRound,
} from "lucide-react";
import { useAuth } from "@/components/auth-modal";
import { SafetyReportModal, type SafetyReportTarget } from "@/components/safety-report-modal";
import { supabase } from "@/lib/supabase/client";
import { useChatIdentity } from "@/lib/chat/use-chat-identity";
import {
  deleteMessage,
  getConversationState,
  getMessages,
  getOtherPeer,
  getPeerLastRead,
  getPublicKey,
  respondMessageRequest,
  sendMessage,
  sendRequestMessage,
  type ChatPeer,
  type ConversationState,
  type MessageRow,
} from "@/lib/chat/client";
import { blockUser } from "@/lib/social/client";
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
            onClick={() => openAuthModal("Sign in to open your messages.")}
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
  const router = useRouter();
  const [peer, setPeer] = useState<ChatPeer | null>(null);
  const [conversation, setConversation] = useState<ConversationState | null>(
    null,
  );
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
  const [peerTyping, setPeerTyping] = useState(false);
  const [peerLastRead, setPeerLastRead] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [reportTarget, setReportTarget] = useState<SafetyReportTarget | null>(null);
  const channelRef = useRef<ReturnType<typeof supabase.channel> | null>(null);
  const typingTimerRef = useRef<number | null>(null);
  const lastTypingSentRef = useRef(0);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const atBottomRef = useRef(true);

  const markRead = useCallback(() => {
    void supabase
      .rpc("mark_conversation_read", { p_conversation_id: conversationId })
      .then(() => window.dispatchEvent(new Event("forgevyn:unread")));
  }, [conversationId]);

  const load = useCallback(async () => {
    if (!privateKey) return;

    setLoading(true);
    setError(null);

    const [other, rows, state, lastRead] = await Promise.all([
      getOtherPeer(conversationId, userId),
      getMessages(conversationId),
      getConversationState(conversationId),
      getPeerLastRead(conversationId, userId),
    ]);

    setPeer(other);
    setConversation(state);
    setMessages(rows);
    setPeerLastRead(lastRead);
    setPeerKeyMissing(false);
    markRead();

    if (other) {
      const { publicKey, error: keyLookupError } = await getPublicKey(other.id);

      if (keyLookupError) {
        setError("Couldn't connect to chat right now. Try reloading.");
      } else if (!publicKey) {
        // The conversation exists; their key is created the next time they
        // sign in, so this is a waiting state rather than an error.
        setPeerKeyMissing(true);
      } else {
        try {
          setSharedKey(await deriveSharedKey(privateKey, publicKey));
        } catch {
          setError("Could not connect this chat to the other player.");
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
        .on("broadcast", { event: "typing" }, (payload) => {
          const sender = (payload.payload as { userId?: unknown } | null)?.userId;
          if (typeof sender !== "string" || sender === userId) return;

          setPeerTyping(true);
          if (typingTimerRef.current) window.clearTimeout(typingTimerRef.current);
          typingTimerRef.current = window.setTimeout(
            () => setPeerTyping(false),
            2600,
          );
        })
        .subscribe();

      channelRef.current = channel;
    } catch {
      channel = null;
    }

    return () => {
      channelRef.current = null;
      if (typingTimerRef.current) window.clearTimeout(typingTimerRef.current);
      if (channel) void supabase.removeChannel(channel);
    };
  }, [conversationId, channelId, markRead, userId]);

  function notifyTyping() {
    const now = Date.now();
    if (now - lastTypingSentRef.current < 1200) return;
    lastTypingSentRef.current = now;

    void channelRef.current?.send({
      type: "broadcast",
      event: "typing",
      payload: { userId },
    });
  }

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

    const sentByMeNow = messages.filter(
      (item) => item.sender_id === userId,
    ).length;
    const canSendNow =
      Boolean(sharedKey) &&
      (conversation?.status !== "pending" ||
        (conversation.requestedBy === userId && sentByMeNow === 0));

    if (!text || !sharedKey || !peer || sending || !canSendNow) return;

    setSending(true);
    setError(null);

    try {
      const payload = await encryptMessage(sharedKey, text);

      // The first message of a pending request goes through the server-side
      // spam checks with a hash of the normalized plaintext.
      const result =
        conversation?.status === "pending" && conversation.requestedBy === userId
          ? await sendRequestMessage({ conversationId, payload, text })
          : await sendMessage({ conversationId, senderId: userId, payload });

      if (result.error || !result.row) {
        setError(result.error ?? "Could not send that message.");
      } else {
        const row = result.row;
        setMessages((current) =>
          current.some((item) => item.id === row.id) ? current : [...current, row],
        );
        setTexts((current) => ({ ...current, [row.id]: text }));
        setDraft("");
        if (composerRef.current) composerRef.current.style.height = "auto";
        atBottomRef.current = true;
        setShowJump(false);
      }
    } catch {
      setError("Could not encrypt that message.");
    } finally {
      setSending(false);
    }
  }

  const sentByMe = messages.filter((item) => item.sender_id === userId).length;
  const lastOwnId =
    [...messages].reverse().find((item) => item.sender_id === userId)?.id ??
    null;
  const canSend =
    Boolean(sharedKey) &&
    (conversation?.status !== "pending" ||
      (conversation.requestedBy === userId && sentByMe === 0));

  async function handleDelete(id: string) {
    if (!window.confirm("Delete this message?")) return;

    const result = await deleteMessage(id);
    if (result) {
      setError(result);
      return;
    }

    setMessages((current) => current.filter((item) => item.id !== id));
    setTexts((current) => {
      const next = { ...current };
      delete next[id];
      return next;
    });
  }

  async function handleBlock() {
    if (!peer) return;

    if (
      !window.confirm(
        `Block @${peer.username}? They won't be able to message you again.`,
      )
    ) {
      return;
    }

    const result = await blockUser(peer.id);
    if (result) {
      setError(result);
      return;
    }

    router.replace("/messages");
  }

  async function answerRequest(accept: boolean) {
    const result = await respondMessageRequest(conversationId, accept);
    if (result) {
      setError(result);
      return;
    }

    if (accept) await load();
    else router.replace("/messages");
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
          <p className="flex flex-wrap items-baseline gap-x-2 truncate text-sm font-semibold text-white">
            {peer?.display_name ?? peer?.username ?? "Conversation"}
            {peer && (
              <span className="text-xs font-normal text-slate-500">
                @{peer.username}
              </span>
            )}
          </p>
          <p className="text-xs text-slate-500">Direct message</p>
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

        <div className="relative">
          <button
            type="button"
            onClick={() => setMenuOpen((value) => !value)}
            aria-label="Chat options"
            aria-expanded={menuOpen}
            className="rounded-lg p-2 text-slate-400 transition-colors hover:bg-white/10 hover:text-white"
          >
            <MoreHorizontal className="h-4 w-4" />
          </button>

          {menuOpen && peer && (
            <div className="animate-pop absolute right-0 top-11 z-20 w-44 overflow-hidden rounded-xl border border-white/10 bg-[#0b1220] shadow-2xl">
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  void handleBlock();
                }}
                className="flex w-full items-center gap-2 px-3 py-2.5 text-xs font-medium text-rose-200 transition-colors hover:bg-rose-500/10"
              >
                <ShieldBan className="h-3.5 w-3.5" />
                Block @{peer.username}
              </button>
            </div>
          )}
        </div>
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

      {conversation?.status === "pending" && (
        <div className="animate-slide-up mt-3 rounded-xl border border-accent/25 bg-accent/[0.06] p-4 text-xs leading-5 text-slate-300">
          {conversation.requestedBy === userId ? (
            <p>
              <span className="font-medium text-white">Message request sent.</span>{" "}
              You can send one message until @{peer?.username ?? "they"} accepts.
            </p>
          ) : (
            <>
              <p>
                <span className="font-medium text-white">
                  @{peer?.username ?? "Someone"} wants to message you.
                </span>{" "}
                Accept to start chatting.
              </p>
              <div className="mt-2 flex gap-2">
                <button
                  type="button"
                  onClick={() => void answerRequest(true)}
                  className="rounded-lg bg-accent px-3 py-1.5 text-[11px] font-semibold text-[#04120a] transition hover:brightness-110"
                >
                  Accept
                </button>
                <button
                  type="button"
                  onClick={() => void answerRequest(false)}
                  className="rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-[11px] font-medium text-slate-300 transition hover:text-rose-300"
                >
                  Decline
                </button>
              </div>
            </>
          )}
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
                    className={`animate-fade-in group flex items-end gap-1.5 ${
                      message.sender_id === userId
                        ? "justify-end"
                        : "justify-start"
                    }`}
                  >
                    {message.sender_id === userId ? (
                      <button
                        type="button"
                        onClick={() => void handleDelete(message.id)}
                        aria-label="Delete message"
                        className="mb-1 rounded-lg p-1.5 text-slate-500 opacity-0 transition-colors hover:bg-white/10 hover:text-rose-300 focus-visible:opacity-100 group-hover:opacity-100"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    ) : (
                      <button
                        type="button"
                        aria-label="Report message"
                        title="Report message"
                        onContextMenu={(event) => {
                          event.preventDefault();
                          setReportTarget({
                            type: "message",
                            messageId: message.id,
                            conversationId,
                            reportedUserId: message.sender_id,
                            reportedText: texts[message.id] ?? "",
                          });
                        }}
                        onClick={() =>
                          setReportTarget({
                            type: "message",
                            messageId: message.id,
                            conversationId,
                            reportedUserId: message.sender_id,
                            reportedText: texts[message.id] ?? "",
                          })
                        }
                        className="mb-1 rounded-lg p-1.5 text-slate-500 opacity-100 transition-colors hover:bg-white/10 hover:text-rose-300 sm:opacity-0 sm:focus-visible:opacity-100 sm:group-hover:opacity-100"
                      >
                        <Flag className="h-3.5 w-3.5" />
                      </button>
                    )}

                    <div
                      className={`flex max-w-[85%] flex-col ${
                        message.sender_id === userId
                          ? "items-end"
                          : "items-start"
                      }`}
                    >
                      <div
                        className={`whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2 text-sm ${
                          message.sender_id === userId
                            ? "rounded-br-md bg-accent text-[#04120a]"
                            : "rounded-bl-md border border-white/[0.08] bg-white/[0.05] text-slate-100"
                        }`}
                      >
                        {texts[message.id] ?? "Decrypting…"}
                      </div>

                      {message.id === lastOwnId &&
                        peerLastRead &&
                        new Date(peerLastRead).getTime() >=
                          new Date(message.created_at).getTime() && (
                          <span className="mt-0.5 text-[10px] text-slate-500">
                            Seen
                          </span>
                        )}
                    </div>
                  </div>
                </Fragment>
              );
            })
          )}
          {peerTyping && (
            <div className="animate-fade-in flex justify-start">
              <div className="flex items-center gap-1 rounded-2xl rounded-bl-md border border-white/[0.08] bg-white/[0.05] px-3.5 py-3 text-slate-400">
                <span className="typing-dot" />
                <span className="typing-dot" />
                <span className="typing-dot" />
              </div>
            </div>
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
            notifyTyping();
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
          maxLength={2000}
          placeholder={
            conversation?.status === "pending" &&
            conversation.requestedBy !== userId
              ? "Accept the request to reply"
              : conversation?.status === "pending" && sentByMe > 0
                ? "Waiting for them to accept"
                : sharedKey
                  ? "Write a message…"
                  : peerKeyMissing
                    ? "Waiting for them to join chat…"
                    : "Chat is loading…"
          }
          disabled={!canSend || sending}
          className="min-h-11 max-h-[120px] min-w-0 flex-1 resize-none rounded-xl border border-white/[0.08] bg-black/30 px-4 py-3 text-sm text-white placeholder:text-slate-600 focus:border-accent/50 focus:outline-none focus:ring-2 focus:ring-accent/30 disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={!canSend || sending || !draft.trim()}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-accent text-[#04120a] transition hover:brightness-110 active:scale-95 disabled:cursor-not-allowed disabled:opacity-40"
          aria-label="Send message"
        >
          <Send className="h-4 w-4" />
        </button>
      </form>

      {reportTarget && (
        <SafetyReportModal target={reportTarget} onClose={() => setReportTarget(null)} />
      )}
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
