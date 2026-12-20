import { supabase } from "@/lib/supabase/client";
import type { EncryptedPayload, StoredChatKey } from "./crypto";

export type ChatKeyRow = StoredChatKey & { user_id: string; created_at?: string };

export type ChatPeer = {
  id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
};

export type ConversationSummary = {
  id: string;
  created_at: string;
  peer: ChatPeer | null;
  status: string;
  requestedBy: string | null;
};

export type ConversationState = {
  id: string;
  status: string;
  requestedBy: string | null;
};

export type MessageRow = {
  id: string;
  conversation_id: string;
  sender_id: string;
  ciphertext: string;
  iv: string;
  created_at: string;
  edited_at?: string | null;
  reply_to_id?: string | null;
};

export type ConversationSettings = {
  conversationId: string;
  pinnedAt: string | null;
  mutedAt: string | null;
};

export type PinnedMessage = {
  id: string;
  conversation_id: string;
  sender_id: string;
  ciphertext: string;
  iv: string;
  created_at: string;
};

function toPeer(value: unknown): ChatPeer | null {
  if (!value || typeof value !== "object") return null;
  const row = Array.isArray(value) ? value[0] : value;
  if (!row || typeof row !== "object") return null;

  const record = row as Record<string, unknown>;
  if (typeof record.id !== "string") return null;

  return {
    id: record.id,
    username: String(record.username ?? "player"),
    display_name:
      typeof record.display_name === "string" ? record.display_name : null,
    avatar_url: typeof record.avatar_url === "string" ? record.avatar_url : null,
  };
}

export async function getChatKey(userId: string): Promise<ChatKeyRow | null> {
  // Private keys are owner-only in RLS; public keys are read from user_public_keys.
  const { data, error } = await supabase
    .from("user_chat_keys")
    .select("user_id, private_key_raw, created_at")
    .eq("user_id", userId)
    .maybeSingle();

  if (error || !data || typeof data.private_key_raw !== "string") return null;

  const { publicKey } = await getPublicKey(userId);
  if (!publicKey) return null;

  return {
    user_id: userId,
    private_key_raw: data.private_key_raw,
    public_key: publicKey,
    created_at: typeof data.created_at === "string" ? data.created_at : undefined,
  };
}

export async function saveChatKey(
  userId: string,
  identity: StoredChatKey,
): Promise<string | null> {
  const privateResult = await supabase.from("user_chat_keys").upsert({
    user_id: userId,
    private_key_raw: identity.private_key_raw,
  });

  if (privateResult.error) return privateResult.error.message;

  const publicResult = await supabase.from("user_public_keys").upsert({
    user_id: userId,
    public_key: identity.public_key,
  });

  return publicResult.error?.message ?? null;
}

export async function getPublicKey(
  userId: string,
): Promise<{ publicKey: string | null; error: string | null }> {
  const { data, error } = await supabase
    .from("user_public_keys")
    .select("public_key")
    .eq("user_id", userId)
    .maybeSingle();

  if (error) return { publicKey: null, error: error.message };

  return {
    publicKey: typeof data?.public_key === "string" ? data.public_key : null,
    error: null,
  };
}

export async function createConversation(
  targetId: string,
): Promise<{ id: string | null; error: string | null }> {
  const { data, error } = await supabase.rpc("create_conversation_with", {
    p_target_id: targetId,
  });

  return {
    id: typeof data === "string" ? data : null,
    error: error?.message ?? null,
  };
}

export async function listConversations(
  userId: string,
): Promise<ConversationSummary[]> {
  const { data: mine, error: mineError } = await supabase
    .from("conversation_participants")
    .select("conversation_id")
    .eq("user_id", userId);

  if (mineError || !mine?.length) return [];

  const conversationIds = mine.map((row) => row.conversation_id as string);

  const [conversationsResult, participantsResult] = await Promise.all([
    supabase
      .from("conversations")
      .select("id, created_at, status, requested_by")
      .in("id", conversationIds)
      .order("created_at", { ascending: false }),
    supabase
      .from("conversation_participants")
      .select("conversation_id, user_id")
      .in("conversation_id", conversationIds),
  ]);

  const peerIds = [
    ...new Set(
      (participantsResult.data ?? [])
        .filter((row) => row.user_id !== userId)
        .map((row) => row.user_id as string),
    ),
  ];

  const profilesResult = peerIds.length
    ? await supabase
        .from("profiles")
        .select("id, username, display_name, avatar_url")
        .in("id", peerIds)
    : { data: [] };

  const profilesById = new Map<string, ChatPeer>();
  for (const row of profilesResult.data ?? []) {
    const peer = toPeer(row);
    if (peer) profilesById.set(peer.id, peer);
  }

  const peers = new Map<string, ChatPeer>();
  for (const row of participantsResult.data ?? []) {
    if (row.user_id === userId) continue;
    const peer = profilesById.get(row.user_id as string);
    if (peer) peers.set(row.conversation_id as string, peer);
  }

  return (conversationsResult.data ?? []).map((row) => ({
    id: String(row.id),
    created_at: String(row.created_at),
    peer: peers.get(String(row.id)) ?? null,
    status: String(row.status ?? "accepted"),
    requestedBy:
      typeof row.requested_by === "string" ? row.requested_by : null,
  }));
}

export async function getConversationState(
  conversationId: string,
): Promise<ConversationState | null> {
  const { data, error } = await supabase
    .from("conversations")
    .select("id, status, requested_by")
    .eq("id", conversationId)
    .maybeSingle();

  if (error || !data) return null;

  return {
    id: String(data.id),
    status: String(data.status ?? "accepted"),
    requestedBy:
      typeof data.requested_by === "string" ? data.requested_by : null,
  };
}

export async function respondMessageRequest(
  conversationId: string,
  accept: boolean,
): Promise<string | null> {
  const { error } = await supabase.rpc("respond_message_request", {
    p_conversation_id: conversationId,
    p_accept: accept,
  });

  return error?.message ?? null;
}

export async function getOtherPeer(
  conversationId: string,
  userId: string,
): Promise<ChatPeer | null> {
  const { data, error } = await supabase
    .from("conversation_participants")
    .select("user_id")
    .eq("conversation_id", conversationId)
    .neq("user_id", userId)
    .maybeSingle();

  if (error || !data) return null;
  return getProfilePeer(data.user_id as string);
}

async function getProfilePeer(id: string): Promise<ChatPeer | null> {
  const { data, error } = await supabase
    .from("profiles")
    .select("id, username, display_name, avatar_url")
    .eq("id", id)
    .maybeSingle();

  if (error || !data) return null;
  return toPeer(data);
}

export async function getMessages(
  conversationId: string,
): Promise<MessageRow[]> {
  const { data, error } = await supabase
    .from("messages")
    .select(
      "id, conversation_id, sender_id, ciphertext, iv, created_at, edited_at, reply_to_id",
    )
    .eq("conversation_id", conversationId)
    .order("created_at", { ascending: true })
    .limit(300);

  if (error || !data) return [];
  return data as MessageRow[];
}

/**
 * Peer's last-seen time via peer_last_seen(), which returns null unless BOTH
 * participants have read receipts enabled. Never leaks the raw read time.
 */
export async function getPeerLastSeen(
  conversationId: string,
): Promise<string | null> {
  const { data, error } = await supabase.rpc("peer_last_seen", {
    p_conversation_id: conversationId,
  });

  if (error || data === null || data === undefined) return null;
  return typeof data === "string" ? data : null;
}

export async function deleteMessage(id: string): Promise<string | null> {
  const { error } = await supabase.from("messages").delete().eq("id", id);
  return error?.message ?? null;
}

/** Normalize plaintext once so repeated request text can be detected without storing it. */
export function normalizeMessageText(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, " ");
}

/** SHA-256 hex of the normalized text; only the hash ever reaches the server. */
export async function hashMessageText(text: string): Promise<string> {
  const normalized = normalizeMessageText(text);
  if (!normalized) return "";

  if (typeof crypto !== "undefined" && crypto.subtle) {
    const bytes = new TextEncoder().encode(normalized);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  }

  // Fallback for non-secure contexts; still a stable one-way fingerprint.
  let hash = 2166136261;
  for (let index = 0; index < normalized.length; index += 1) {
    hash ^= normalized.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** Send the single first message of a pending request through the spam-check RPC. */
export async function sendRequestMessage(input: {
  conversationId: string;
  payload: EncryptedPayload;
  text: string;
}): Promise<{ row: MessageRow | null; error: string | null }> {
  const textHash = await hashMessageText(input.text);

  const { data, error } = await supabase.rpc("send_request_message", {
    p_conversation_id: input.conversationId,
    p_ciphertext: input.payload.ciphertext,
    p_iv: input.payload.iv,
    p_text_hash: textHash,
  });

  if (error || !data) {
    return { row: null, error: error?.message ?? "Send failed." };
  }

  const { data: row, error: readError } = await supabase
    .from("messages")
    .select(
      "id, conversation_id, sender_id, ciphertext, iv, created_at, edited_at, reply_to_id",
    )
    .eq("id", data as string)
    .single();

  if (readError || !row) {
    return { row: null, error: readError?.message ?? "Send failed." };
  }

  return { row: row as MessageRow, error: null };
}

export async function sendMessage(input: {
  conversationId: string;
  senderId: string;
  payload: EncryptedPayload;
  replyToId?: string | null;
}): Promise<{ row: MessageRow | null; error: string | null }> {
  const { data, error } = await supabase
    .from("messages")
    .insert({
      conversation_id: input.conversationId,
      sender_id: input.senderId,
      ciphertext: input.payload.ciphertext,
      iv: input.payload.iv,
      reply_to_id: input.replyToId ?? null,
    })
    .select(
      "id, conversation_id, sender_id, ciphertext, iv, created_at, edited_at, reply_to_id",
    )
    .single();

  if (error || !data) return { row: null, error: error?.message ?? "Send failed." };
  return { row: data as MessageRow, error: null };
}

/** Re-encrypt an edited message; only the ciphertext reaches the server. */
export async function editMessage(input: {
  messageId: string;
  payload: EncryptedPayload;
}): Promise<string | null> {
  const { error } = await supabase
    .from("messages")
    .update({
      ciphertext: input.payload.ciphertext,
      iv: input.payload.iv,
      edited_at: new Date().toISOString(),
    })
    .eq("id", input.messageId);

  return error?.message ?? null;
}

export async function deleteMessageForMe(id: string): Promise<string | null> {
  const { error } = await supabase.rpc("hide_message", { p_message_id: id });
  return error?.message ?? null;
}

export async function pinMessage(id: string): Promise<string | null> {
  const { error } = await supabase.rpc("pin_message", { p_message_id: id });
  return error?.message ?? null;
}

export async function unpinMessage(id: string): Promise<string | null> {
  const { error } = await supabase.rpc("unpin_message", { p_message_id: id });
  return error?.message ?? null;
}

export async function getPinnedMessages(): Promise<PinnedMessage[]> {
  const { data, error } = await supabase
    .from("message_pins")
    .select(
      "messages:message_id ( id, conversation_id, sender_id, ciphertext, iv, created_at )",
    )
    .order("created_at", { ascending: false });

  if (error || !data) return [];

  return data
    .map((row) => {
      const nested = row.messages as unknown;
      const message = Array.isArray(nested) ? nested[0] : nested;
      if (!message || typeof message !== "object") return null;
      return message as PinnedMessage;
    })
    .filter((message): message is PinnedMessage => message !== null);
}

export async function getMyConversationSettings(): Promise<
  Record<string, ConversationSettings>
> {
  const { data, error } = await supabase.rpc("my_conversation_settings");
  if (error || !data) return {};

  const settings: Record<string, ConversationSettings> = {};
  for (const row of data as Array<Record<string, unknown>>) {
    if (typeof row.conversation_id !== "string") continue;
    settings[row.conversation_id] = {
      conversationId: row.conversation_id,
      pinnedAt: typeof row.pinned_at === "string" ? row.pinned_at : null,
      mutedAt: typeof row.muted_at === "string" ? row.muted_at : null,
    };
  }
  return settings;
}

export async function setConversationPinned(
  conversationId: string,
  pinned: boolean,
): Promise<string | null> {
  const { error } = await supabase.rpc("set_conversation_pinned", {
    p_conversation_id: conversationId,
    p_pinned: pinned,
  });
  return error?.message ?? null;
}

export async function setConversationMuted(
  conversationId: string,
  muted: boolean,
): Promise<string | null> {
  const { error } = await supabase.rpc("set_conversation_muted", {
    p_conversation_id: conversationId,
    p_muted: muted,
  });
  return error?.message ?? null;
}

export async function deleteConversationForMe(
  conversationId: string,
): Promise<string | null> {
  const { error } = await supabase.rpc("delete_conversation_for_me", {
    p_conversation_id: conversationId,
  });
  return error?.message ?? null;
}
