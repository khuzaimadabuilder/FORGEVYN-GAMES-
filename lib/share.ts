import { supabase } from "@/lib/supabase/client";
import { createConversation, getPublicKey, sendMessage } from "@/lib/chat/client";
import { ensureChatIdentity } from "@/lib/chat/use-chat-identity";
import { deriveSharedKey, encryptMessage } from "@/lib/chat/crypto";

export type ShareableGame = {
  id: string;
  title: string;
};

export function gameShareUrl(gameId: string): string {
  return `${window.location.origin}/?start=${gameId}`;
}

export function gameShareText(game: ShareableGame): string {
  return `🎮 ${game.title}\n${gameShareUrl(game.id)}`;
}

/** Sends a game link into the target player's DM. Returns an error or null. */
export async function shareGameToUser(
  targetId: string,
  game: ShareableGame,
): Promise<string | null> {
  const { data: auth } = await supabase.auth.getUser();
  const me = auth.user?.id;

  if (!me) return "Sign in to share inside ForgeVyn.";

  const conversation = await createConversation(targetId);
  if (conversation.error || !conversation.id) {
    return conversation.error ?? "Could not open a chat with that player.";
  }

  const peerKey = await getPublicKey(targetId);
  if (peerKey.error) return peerKey.error;
  if (!peerKey.publicKey) {
    return "They need to open ForgeVyn chat once before they can receive messages.";
  }

  const privateKey = await ensureChatIdentity(me);
  const sharedKey = await deriveSharedKey(privateKey, peerKey.publicKey);
  const payload = await encryptMessage(sharedKey, gameShareText(game));

  const result = await sendMessage({
    conversationId: conversation.id,
    senderId: me,
    payload,
  });

  return result.error;
}
