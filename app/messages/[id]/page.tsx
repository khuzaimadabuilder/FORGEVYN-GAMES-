"use client";
import { confirmDialog } from "@/components/confirm-dialog";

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
  BellOff,
  Copy,
  EyeOff,
  Forward,
  Flag,
  Loader,
  MessageCircle,
  MoreHorizontal,
  Pencil,
  Pin,
  Search,
  Send,
  ShieldBan,
  Trash2,
  UserRound,
  X,
} from "lucide-react";
import { useAuth } from "@/components/auth-modal";
import { useToast } from "@/components/toast";
import { SafetyReportModal, type SafetyReportTarget } from "@/components/safety-report-modal";
import { supabase } from "@/lib/supabase/client";
import { useChatIdentity } from "@/lib/chat/use-chat-identity";
import {
  deleteConversationForMe,
  deleteMessage,
  deleteMessageForMe,
  editMessage,
  getConversationState,
  getMessages,
  getMyConversationSettings,
  getOtherPeer,
  getPeerLastSeen,
  getPinnedMessages,
  getPublicKey,
  pinMessage,
  respondMessageRequest,
  sendMessage,
  sendRequestMessage,
  setConversationMuted,
  setConversationPinned,
  unpinMessage,
  type ChatPeer,
  type ConversationState,
  type MessageRow,
} from "@/lib/chat/client";
import { blockUser } from "@/lib/social/client";
import { decryptMessage, deriveSharedKey, encryptMessage } from "@/lib/chat/crypto";
import { useDismissableMenu } from "@/lib/use-dismissable-menu";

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
  const [peerLastSeen, setPeerLastSeen] = useState<string | null>(null);
  const { showToast } = useToast();
  const [menuOpen, setMenuOpen] = useState(false);
  const [reportTarget, setReportTarget] = useState<SafetyReportTarget | null>(null);
  const [settings, setSettings] = useState<{ pinnedAt: string | null; mutedAt: string | null }>({
    pinnedAt: null,
    mutedAt: null,
  });
  const [pinnedMessages, setPinnedMessages] = useState<MessageRow[]>([]);
  const [pinnedLoading, setPinnedLoading] = useState(false);
  const [pinnedError, setPinnedError] = useState<string | null>(null);
  const [openMessageMenu, setOpenMessageMenu] = useState<string | null>(null);
  const [replyTo, setReplyTo] = useState<{ id: string; text: string; sender: string } | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [forwardOpen, setForwardOpen] = useState(false);
  const [forwardMessageId, setForwardMessageId] = useState<string | null>(null);
  const [forwardRows, setForwardRows] = useState<Array<{ id: string; label: string; peerId: string | null }>>([]);
  const [forwardLoading, setForwardLoading] = useState(false);
  const [forwardError, setForwardError] = useState<string | null>(null);
  const [busyMessageId, setBusyMessageId] = useState<string | null>(null);
  const headerMenuRef = useRef<HTMLDivElement | null>(null);
  const messageMenuRef = useRef<HTMLDivElement | null>(null);
  const longPressRef = useRef<number | null>(null);
  const channelRef = useRef<ReturnType<typeof supabase.channel> | null>(null);
  const typingTimerRef = useRef<number | null>(null);
  const lastTypingSentRef = useRef(0);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const atBottomRef = useRef(true);

  useDismissableMenu(menuOpen, () => setMenuOpen(false), headerMenuRef);
  useDismissableMenu(Boolean(openMessageMenu), () => setOpenMessageMenu(null), messageMenuRef);

  const refreshPeerSeen = useCallback(async () => {
    setPeerLastSeen(await getPeerLastSeen(conversationId));
  }, [conversationId]);

  const markRead = useCallback(() => {
    void supabase
      .rpc("mark_conversation_read", { p_conversation_id: conversationId })
      .then(() => {
        window.dispatchEvent(new Event("forgevyn:unread"));
        void refreshPeerSeen();
      });
  }, [conversationId, refreshPeerSeen]);

  // Light poll while the thread is visible so "Seen" appears without a reload.
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refreshPeerSeen();
    }, 15000);

    const onVisible = () => {
      if (document.visibilityState === "visible") void refreshPeerSeen();
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refreshPeerSeen]);

  const load = useCallback(async () => {
    if (!privateKey) return;

    setLoading(true);
    setError(null);

    const [other, rows, state, lastSeen] = await Promise.all([
      getOtherPeer(conversationId, userId),
      getMessages(conversationId),
      getConversationState(conversationId),
      getPeerLastSeen(conversationId),
    ]);

    setPeer(other);
    setConversation(state);
    setMessages(rows);
    setPeerLastSeen(lastSeen);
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

  const loadExtras = useCallback(async () => {
    setPinnedLoading(true);
    setPinnedError(null);

    const [allSettings, pins] = await Promise.all([
      getMyConversationSettings(),
      getPinnedMessages(),
    ]);

    setSettings({
      pinnedAt: allSettings[conversationId]?.pinnedAt ?? null,
      mutedAt: allSettings[conversationId]?.mutedAt ?? null,
    });
    setPinnedMessages(pins.filter((message) => message.conversation_id === conversationId));
    setPinnedLoading(false);
  }, [conversationId]);

  useEffect(() => {
    queueMicrotask(() => {
      void loadExtras();
    });
  }, [loadExtras]);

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
    // New messages may mean the peer just read ours.
    queueMicrotask(() => {
      void refreshPeerSeen();
    });
  }, [messages.length, refreshPeerSeen]);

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
          : await sendMessage({
              conversationId,
              senderId: userId,
              payload,
              replyToId: replyTo?.id ?? null,
            });

      if (result.error || !result.row) {
        setError(result.error ?? "Could not send that message.");
      } else {
        const row = result.row;
        setMessages((current) =>
          current.some((item) => item.id === row.id) ? current : [...current, row],
        );
        setTexts((current) => ({ ...current, [row.id]: text }));
        setDraft("");
        setReplyTo(null);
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

  async function handleBlock() {
    if (!peer) return;

    if (
      !await confirmDialog(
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

  async function toggleConversationPin() {
    setMenuOpen(false);
    const error = await setConversationPinned(conversationId, !settings.pinnedAt);
    if (error) {
      showToast("Could not update this chat.", "error");
      return;
    }
    showToast(settings.pinnedAt ? "Chat unpinned." : "Chat pinned.", "success");
    setSettings((current) => ({
      ...current,
      pinnedAt: current.pinnedAt ? null : new Date().toISOString(),
    }));
  }

  async function toggleConversationMute() {
    setMenuOpen(false);
    const error = await setConversationMuted(conversationId, !settings.mutedAt);
    if (error) {
      showToast("Could not update this chat.", "error");
      return;
    }
    showToast(settings.mutedAt ? "Chat unmuted." : "Chat muted.", "success");
    setSettings((current) => ({
      ...current,
      mutedAt: current.mutedAt ? null : new Date().toISOString(),
    }));
  }

  async function deleteConversation() {
    setMenuOpen(false);
    if (!await confirmDialog("Delete this chat for you? The other person keeps theirs.")) {
      return;
    }
    const error = await deleteConversationForMe(conversationId);
    if (error) {
      showToast("Could not delete this chat.", "error");
      return;
    }
    showToast("Chat deleted.", "success");
    window.dispatchEvent(new Event("forgevyn:unread"));
    router.replace("/messages");
  }

  function startMessageLongPress(messageId: string, text: string, sender: string) {
    if (longPressRef.current !== null) window.clearTimeout(longPressRef.current);
    longPressRef.current = window.setTimeout(() => {
      setOpenMessageMenu(messageId);
      setReplyTo({ id: messageId, text, sender });
      longPressRef.current = null;
    }, 450);
  }

  function cancelMessageLongPress() {
    if (longPressRef.current !== null) {
      window.clearTimeout(longPressRef.current);
      longPressRef.current = null;
    }
  }

  async function copyMessage(text: string) {
    setOpenMessageMenu(null);
    try {
      await navigator.clipboard.writeText(text);
      showToast("Message copied.", "success");
    } catch {
      showToast("Could not copy that message.", "error");
    }
  }

  async function saveEdit(message: MessageRow) {
    if (!sharedKey || !editText.trim()) return;
    setBusyMessageId(message.id);

    const payload = await encryptMessage(sharedKey, editText.trim());
    const error = await editMessage({ messageId: message.id, payload });
    if (error) {
      showToast("Could not edit that message.", "error");
    } else {
      setMessages((current) =>
        current.map((item) =>
          item.id === message.id
            ? {
                ...item,
                ciphertext: payload.ciphertext,
                iv: payload.iv,
                edited_at: new Date().toISOString(),
              }
            : item,
        ),
      );
      setTexts((current) => ({ ...current, [message.id]: editText.trim() }));
      setEditingId(null);
      showToast("Message edited.", "success");
    }

    setBusyMessageId(null);
  }

  async function toggleMessagePin(message: MessageRow) {
    setOpenMessageMenu(null);
    const isPinned = pinnedMessages.some((item) => item.id === message.id);
    const error = isPinned
      ? await unpinMessage(message.id)
      : await pinMessage(message.id);

    if (error) {
      showToast("Could not update the pin.", "error");
      return;
    }

    showToast(isPinned ? "Message unpinned." : "Message pinned.", "success");
    await loadExtras();
  }

  async function hideFromMe(message: MessageRow) {
    setOpenMessageMenu(null);
    const error = await deleteMessageForMe(message.id);
    if (error) {
      showToast("Could not hide that message.", "error");
      return;
    }
    setMessages((current) => current.filter((item) => item.id !== message.id));
    showToast("Message hidden from you.", "success");
  }

  async function takeBack(message: MessageRow) {
    setOpenMessageMenu(null);
    if (!await confirmDialog("Take this message back for everyone?")) return;

    const error = await deleteMessage(message.id);
    if (error) {
      showToast("Could not take that message back.", "error");
      return;
    }
    setMessages((current) => current.filter((item) => item.id !== message.id));
    showToast("Message taken back.", "success");
  }

  async function openForwardPicker(message?: MessageRow) {
    if (message) setForwardMessageId(message.id);
    setOpenMessageMenu(null);
    setForwardOpen(true);
    setForwardLoading(true);
    setForwardError(null);

    const { data, error } = await supabase.rpc("conversation_summaries");
    if (error || !Array.isArray(data)) {
      setForwardError("Could not load conversations right now.");
      setForwardLoading(false);
      return;
    }

    setForwardRows(
      data
        .filter((row: Record<string, unknown>) => row.conversation_id !== conversationId)
        .map((row: Record<string, unknown>) => ({
          id: String(row.conversation_id),
          label: String(row.peer_display_name ?? row.peer_username ?? "Conversation"),
          peerId: typeof row.peer_id === "string" ? row.peer_id : null,
        })),
    );
    setForwardLoading(false);
  }

  async function forwardMessage(message: MessageRow, target: { id: string; peerId: string | null }) {
    const plaintext = texts[message.id] ?? "";
    if (!target.peerId || !privateKey) {
      showToast("That conversation is not ready yet.", "error");
      return;
    }

    setBusyMessageId(message.id);
    setForwardOpen(false);

    try {
      const { publicKey, error: keyLookupError } = await getPublicKey(target.peerId);
      if (keyLookupError || !publicKey) {
        showToast("Could not read that player's key yet.", "error");
        return;
      }

      const destinationKey = await deriveSharedKey(privateKey, publicKey);
      const payload = await encryptMessage(destinationKey, plaintext);
      const result = await sendMessage({
        conversationId: target.id,
        senderId: userId,
        payload,
      });

      if (result.error) {
        showToast("Could not forward that message.", "error");
        return;
      }

      showToast("Message forwarded.", "success");
    } catch {
      showToast("Could not forward that message.", "error");
    } finally {
      setBusyMessageId(null);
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

        <div
          className="relative select-none"
          style={{ WebkitTouchCallout: "none" }}
          onContextMenu={(event) => {
            event.preventDefault();
            cancelMessageLongPress();
            setMenuOpen(true);
          }}
          onTouchStart={() => {
            if (longPressRef.current !== null) window.clearTimeout(longPressRef.current);
            longPressRef.current = window.setTimeout(() => {
              setMenuOpen(true);
              longPressRef.current = null;
            }, 450);
          }}
          onTouchEnd={cancelMessageLongPress}
          onTouchMove={cancelMessageLongPress}
        >
          <button
            type="button"
            onClick={() => setMenuOpen((value) => !value)}
            aria-label="Chat options"
            aria-expanded={menuOpen}
            className="rounded-lg p-2 text-slate-400 opacity-0 transition-colors hover:bg-white/10 hover:text-white focus-visible:opacity-100 sm:opacity-100"
          >
            <MoreHorizontal className="h-4 w-4" />
          </button>

          {menuOpen && peer && (
            <div
              ref={headerMenuRef}
              className="animate-pop absolute right-0 top-11 z-20 w-44 overflow-hidden rounded-xl border border-white/10 bg-[#0b1220] shadow-2xl"
            >
              <button
                type="button"
                onClick={() => void toggleConversationPin()}
                className="flex w-full items-center gap-2 px-3 py-2.5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/5 hover:text-accent"
              >
                <Pin className="h-3.5 w-3.5" />
                {settings.pinnedAt ? "Unpin" : "Pin"}
              </button>
              <button
                type="button"
                onClick={() => void toggleConversationMute()}
                className="flex w-full items-center gap-2 px-3 py-2.5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/5 hover:text-accent"
              >
                <BellOff className="h-3.5 w-3.5" />
                {settings.mutedAt ? "Unmute" : "Mute"}
              </button>
              <button
                type="button"
                onClick={() => void deleteConversation()}
                className="flex w-full items-center gap-2 px-3 py-2.5 text-xs font-medium text-rose-200 transition-colors hover:bg-rose-500/10"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete
              </button>
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  void handleBlock();
                }}
                className="flex w-full items-center gap-2 border-t border-white/[0.06] px-3 py-2.5 text-xs font-medium text-rose-200 transition-colors hover:bg-rose-500/10"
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

      {pinnedMessages.map((pinned) => (
        <div
          key={pinned.id}
          className="animate-slide-up mt-2 flex items-start gap-2 rounded-xl border border-accent/30 bg-accent/[0.07] px-3 py-2"
        >
          <Pin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
          <div className="min-w-0 flex-1">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-accent">
              Pinned message
            </p>
            <p className="mt-0.5 line-clamp-2 whitespace-pre-wrap text-xs text-slate-300">
              {texts[pinned.id] ?? "Decrypting…"}
            </p>
            {pinnedError && (
              <p className="mt-1 text-[10px] text-rose-300">{pinnedError}</p>
            )}
          </div>
          <button
            type="button"
            aria-label="Unpin message"
            onClick={() => void toggleMessagePin(pinned)}
            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-white/10 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
      {pinnedLoading && pinnedMessages.length === 0 && (
        <div className="mt-2 flex justify-center py-2">
          <Loader className="h-4 w-4 animate-spin text-accent" />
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
                    className={`animate-fade-in group relative flex items-end gap-1.5 select-none ${
                      message.sender_id === userId
                        ? "justify-end"
                        : "justify-start"
                    }`}
                    style={{ WebkitTouchCallout: "none" }}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      cancelMessageLongPress();
                      setOpenMessageMenu(message.id);
                    }}
                    onTouchStart={() =>
                      startMessageLongPress(message.id, texts[message.id] ?? "", message.sender_id)
                    }
                    onTouchEnd={cancelMessageLongPress}
                    onTouchMove={cancelMessageLongPress}
                  >
                    <button
                      type="button"
                      aria-label="Message options"
                      onClick={() =>
                        setOpenMessageMenu(openMessageMenu === message.id ? null : message.id)
                      }
                      className="mb-1 rounded-lg p-1.5 text-slate-500 opacity-0 transition-colors hover:bg-white/10 hover:text-white focus-visible:opacity-100 group-hover:opacity-100 sm:opacity-100"
                    >
                      <MoreHorizontal className="h-3.5 w-3.5" />
                    </button>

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
                        {message.reply_to_id && texts[message.reply_to_id] && (
                          <span
                            className={`mb-1.5 block border-l-2 pl-2 text-[11px] opacity-70 ${
                              message.sender_id === userId
                                ? "border-[#04120a]/40"
                                : "border-accent/50"
                            }`}
                          >
                            {texts[message.reply_to_id]}
                          </span>
                        )}
                        {texts[message.id] ?? "Decrypting…"}
                        {message.edited_at && (
                          <span className="ml-1 text-[10px] opacity-60">edited</span>
                        )}
                      </div>

                      {editingId === message.id && (
                        <div className="mt-1.5 w-full max-w-xs rounded-xl border border-accent/30 bg-black/30 p-2">
                          <textarea
                            value={editText}
                            onChange={(event) => setEditText(event.target.value.slice(0, 2000))}
                            rows={2}
                            className="w-full resize-none rounded-lg bg-white/5 px-2 py-1.5 text-xs text-white focus:outline-none"
                          />
                          <div className="mt-1 flex justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              className="rounded-md px-2 py-1 text-[11px] text-slate-400"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              disabled={busyMessageId === message.id || !editText.trim()}
                              onClick={() => void saveEdit(message)}
                              className="rounded-md bg-accent px-2 py-1 text-[11px] font-semibold text-[#04120a] disabled:opacity-50"
                            >
                              Save
                            </button>
                          </div>
                        </div>
                      )}

                      {message.id === lastOwnId &&
                        peerLastSeen &&
                        new Date(peerLastSeen).getTime() >=
                          new Date(message.created_at).getTime() && (
                          <span className="mt-0.5 text-[10px] text-slate-500">
                            Seen
                          </span>
                        )}
                    </div>

                    {openMessageMenu === message.id && (
                      <div
                        ref={messageMenuRef}
                        className={`animate-pop absolute top-8 z-30 w-44 overflow-hidden rounded-xl border border-white/10 bg-[#0b1220] shadow-xl ${
                          message.sender_id === userId ? "right-10" : "left-10"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setOpenMessageMenu(null);
                            setReplyTo({
                              id: message.id,
                              text: texts[message.id] ?? "",
                              sender: message.sender_id === userId ? "you" : (peer?.username ?? "them"),
                            });
                            composerRef.current?.focus();
                          }}
                          className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-xs text-slate-200 hover:bg-white/5"
                        >
                          <MessageCircle className="h-3.5 w-3.5" />
                          Reply
                        </button>
                        <button
                          type="button"
                          onClick={() => void openForwardPicker(message)}
                          className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-xs text-slate-200 hover:bg-white/5"
                        >
                          <Forward className="h-3.5 w-3.5" />
                          Forward
                        </button>
                        {message.sender_id === userId && (
                          <button
                            type="button"
                            onClick={() => {
                              setOpenMessageMenu(null);
                              setEditingId(message.id);
                              setEditText(texts[message.id] ?? "");
                            }}
                            className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-xs text-slate-200 hover:bg-white/5"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                            Edit
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void copyMessage(texts[message.id] ?? "")}
                          className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-xs text-slate-200 hover:bg-white/5"
                        >
                          <Copy className="h-3.5 w-3.5" />
                          Copy
                        </button>
                        <button
                          type="button"
                          onClick={() => void toggleMessagePin(message)}
                          className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-xs text-slate-200 hover:bg-white/5"
                        >
                          <Pin className="h-3.5 w-3.5" />
                          {pinnedMessages.some((item) => item.id === message.id) ? "Unpin" : "Pin"}
                        </button>
                        <button
                          type="button"
                          onClick={() => void hideFromMe(message)}
                          className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-xs text-amber-200 hover:bg-amber-500/10"
                        >
                          <EyeOff className="h-3.5 w-3.5" />
                          Delete from me
                        </button>
                        {message.sender_id === userId && (
                          <button
                            type="button"
                            onClick={() => void takeBack(message)}
                            className="flex w-full items-center gap-2 border-t border-white/[0.06] px-3 py-2.5 text-left text-xs text-rose-200 hover:bg-rose-500/10"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            Take it back
                          </button>
                        )}
                        {message.sender_id !== userId && (
                          <button
                            type="button"
                            onClick={() => {
                              setOpenMessageMenu(null);
                              setReportTarget({
                                type: "message",
                                messageId: message.id,
                                conversationId,
                                reportedUserId: message.sender_id,
                                reportedText: texts[message.id] ?? "",
                              });
                            }}
                            className="flex w-full items-center gap-2 border-t border-white/[0.06] px-3 py-2.5 text-left text-xs text-rose-200 hover:bg-rose-500/10"
                          >
                            <Flag className="h-3.5 w-3.5" />
                            Report message
                          </button>
                        )}
                      </div>
                    )}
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
        className="border-t border-white/[0.06] pt-3"
      >
        {replyTo && (
          <div className="mb-2 flex items-start gap-2 rounded-lg border border-accent/25 bg-accent/[0.06] px-3 py-2">
            <div className="min-w-0 flex-1">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-accent">
                Replying to {replyTo.sender}
              </p>
              <p className="mt-0.5 line-clamp-2 text-xs text-slate-300">
                {replyTo.text}
              </p>
            </div>
            <button
              type="button"
              aria-label="Cancel reply"
              onClick={() => setReplyTo(null)}
              className="rounded-lg p-1 text-slate-400 hover:bg-white/10 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        <div className="flex items-end gap-2">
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
        </div>
      </form>

      {forwardOpen && (
        <div
          className="fixed inset-0 z-[150] flex items-end justify-center bg-black/75 backdrop-blur-sm sm:items-center sm:p-4"
          onClick={() => setForwardOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label="Forward message"
        >
          <div
            className="animate-slide-up max-h-[80dvh] w-full max-w-md overflow-hidden rounded-t-3xl border border-white/10 bg-[#0b1424] sm:rounded-3xl sm:animate-pop"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-white/[0.06] px-4 py-3">
              <h2 className="text-sm font-semibold text-white">Forward to…</h2>
              <button
                type="button"
                aria-label="Close forward dialog"
                onClick={() => setForwardOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {forwardLoading ? (
              <div className="flex justify-center py-10">
                <Loader className="h-5 w-5 animate-spin text-accent" />
              </div>
            ) : forwardError ? (
              <p className="m-4 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
                {forwardError}
              </p>
            ) : forwardRows.length === 0 ? (
              <p className="px-6 py-10 text-center text-xs text-slate-500">
                No other conversations to forward to yet.
              </p>
            ) : (
              <ul className="max-h-[60dvh] overflow-y-auto divide-y divide-white/[0.06]">
                {forwardRows.map((row) => (
                  <li key={row.id}>
                    <button
                      type="button"
                      disabled={busyMessageId !== null}
                      onClick={() => {
                        const message = messages.find((item) => item.id === forwardMessageId);
                        if (message) void forwardMessage(message, row);
                        setForwardMessageId(null);
                      }}
                      className="flex w-full items-center gap-3 px-4 py-3 text-left text-sm text-white transition-colors hover:bg-white/5 disabled:opacity-50"
                    >
                      <UserRound className="h-4 w-4 text-slate-500" />
                      <span className="min-w-0 flex-1 truncate">{row.label}</span>
                      <Forward className="h-3.5 w-3.5 text-accent" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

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
