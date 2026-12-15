"use client";

import {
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
import { ArrowLeft, Loader, MessageCircle, Send, UserRound } from "lucide-react";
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
  const bottomRef = useRef<HTMLDivElement | null>(null);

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
  }, [conversationId, userId, privateKey]);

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
          },
        )
        .subscribe();
    } catch {
      channel = null;
    }

    return () => {
      if (channel) void supabase.removeChannel(channel);
    };
  }, [conversationId, channelId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [messages.length]);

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
      }
    } catch {
      setError("Could not encrypt that message.");
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col px-4 pb-4 pt-8 sm:px-6">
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
      </div>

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

      <div className="min-h-[40dvh] flex-1 space-y-2 overflow-y-auto py-5">
        {keyLoading || loading ? (
          <div className="flex justify-center py-10">
            <Loader className="h-5 w-5 animate-spin text-accent" />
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
        ) : (
          messages.map((message) => (
            <div
              key={message.id}
              className={`flex ${message.sender_id === userId ? "justify-end" : "justify-start"}`}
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
          ))
        )}
        <div ref={bottomRef} />
      </div>

      <form onSubmit={handleSubmit} className="flex items-center gap-2 border-t border-white/[0.06] pt-3">
        <input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          maxLength={2000}
          placeholder={sharedKey ? "Write a message…" : "Unlock chat first"}
          disabled={!sharedKey || sending}
          className="h-11 min-w-0 flex-1 rounded-xl border border-white/[0.08] bg-black/30 px-4 text-sm text-white placeholder:text-slate-600 focus:border-accent/50 focus:outline-none focus:ring-2 focus:ring-accent/30 disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={!sharedKey || sending || !draft.trim()}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-accent text-[#04120a] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
          aria-label="Send message"
        >
          <Send className="h-4 w-4" />
        </button>
      </form>
    </div>
  );
}
