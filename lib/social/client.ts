import { supabase } from "@/lib/supabase/client";
import { compressAvatar } from "@/lib/avatar";

export type ProfileRow = {
  id: string;
  username: string;
  display_name: string | null;
  bio: string;
  avatar_url: string | null;
  is_private: boolean;
  message_requests_enabled: boolean;
  read_receipts_enabled: boolean;
  email_moderation_notices: boolean;
  email_ban_notices: boolean;
  push_message_notifications: boolean;
  created_at: string;
};

export type SocialState = {
  clicked: boolean;
  clickedYou: boolean;
  clickCount: number;
  clickedByCount: number;
  blockedByMe: boolean;
  blockedMe: boolean;
};

const PROFILE_SELECT =
  "id, username, display_name, bio, avatar_url, is_private, message_requests_enabled, read_receipts_enabled, email_moderation_notices, email_ban_notices, push_message_notifications, created_at";

function normalizeProfile(row: Record<string, unknown>): ProfileRow {
  return {
    id: String(row.id),
    username: String(row.username),
    display_name:
      typeof row.display_name === "string" && row.display_name.trim()
        ? row.display_name
        : String(row.username),
    bio: typeof row.bio === "string" ? row.bio : "",
    avatar_url: typeof row.avatar_url === "string" ? row.avatar_url : null,
    is_private: Boolean(row.is_private),
    message_requests_enabled: Boolean(row.message_requests_enabled),
    read_receipts_enabled: row.read_receipts_enabled !== false,
    email_moderation_notices: row.email_moderation_notices !== false,
    email_ban_notices: row.email_ban_notices !== false,
    push_message_notifications: row.push_message_notifications !== false,
    created_at: String(row.created_at),
  };
}

export async function getProfileByUsername(
  username: string,
): Promise<ProfileRow | null> {
  const { data, error } = await supabase
    .from("profiles")
    .select(PROFILE_SELECT)
    .ilike("username", username)
    .maybeSingle();

  if (error || !data) return null;
  return normalizeProfile(data as Record<string, unknown>);
}

export async function getProfileById(id: string): Promise<ProfileRow | null> {
  const { data, error } = await supabase
    .from("profiles")
    .select(PROFILE_SELECT)
    .eq("id", id)
    .maybeSingle();

  if (error || !data) return null;
  return normalizeProfile(data as Record<string, unknown>);
}

export async function updateOwnProfile(input: {
  userId: string;
  username: string;
  displayName: string;
  bio: string;
}): Promise<string | null> {
  const { error } = await supabase
    .from("profiles")
    .update({
      username: input.username,
      display_name: input.displayName,
      bio: input.bio,
    })
    .eq("id", input.userId);

  if (!error) return null;
  if (error.code === "23505") return "That username is already taken.";
  if (error.code === "23514") return "Use 3-30 letters, numbers or underscores.";
  return error.message;
}

export async function uploadAvatar(
  userId: string,
  file: File,
): Promise<{ url: string; originalBytes: number; compressedBytes: number }> {
  const compressed = await compressAvatar(file);
  const path = `${userId}/avatar.${compressed.extension}`;

  const { error: uploadError } = await supabase.storage
    .from("avatars")
    .upload(path, compressed.blob, {
      contentType: compressed.blob.type,
      upsert: true,
    });

  if (uploadError) throw new Error(uploadError.message);

  const { data: publicData } = supabase.storage
    .from("avatars")
    .getPublicUrl(path);

  const url = `${publicData.publicUrl}?v=${Date.now()}`;

  const { error: updateError } = await supabase
    .from("profiles")
    .update({ avatar_url: url })
    .eq("id", userId);

  if (updateError) throw new Error(updateError.message);

  return {
    url,
    originalBytes: compressed.originalBytes,
    compressedBytes: compressed.compressedBytes,
  };
}

export async function getSocialState(
  targetId: string,
): Promise<SocialState | null> {
  const { data, error } = await supabase.rpc("social_state", {
    p_target_id: targetId,
  });

  if (error || !data) return null;

  const row = Array.isArray(data) ? data[0] : data;
  return {
    clicked: Boolean(row?.clicked),
    clickedYou: Boolean(row?.clicked_you),
    clickCount: Number(row?.click_count ?? 0),
    clickedByCount: Number(row?.clicked_by_count ?? 0),
    blockedByMe: Boolean(row?.blocked_by_me),
    blockedMe: Boolean(row?.blocked_me),
  };
}

export async function toggleClick(
  targetId: string,
): Promise<{ clicked: boolean | null; error: string | null }> {
  const { data, error } = await supabase.rpc("toggle_click", {
    p_target_id: targetId,
  });

  if (error) return { clicked: null, error: error.message };
  return { clicked: Boolean(data), error: null };
}

export async function setAccountPrivacy(
  userId: string,
  isPrivate: boolean,
): Promise<string | null> {
  const { error } = await supabase
    .from("profiles")
    .update({ is_private: isPrivate })
    .eq("id", userId);

  return error?.message ?? null;
}

export async function setMessageRequests(
  userId: string,
  enabled: boolean,
): Promise<string | null> {
  const { error } = await supabase
    .from("profiles")
    .update({ message_requests_enabled: enabled })
    .eq("id", userId);

  return error?.message ?? null;
}

export async function setReadReceipts(
  userId: string,
  enabled: boolean,
): Promise<string | null> {
  const { error } = await supabase
    .from("profiles")
    .update({ read_receipts_enabled: enabled })
    .eq("id", userId);

  return error?.message ?? null;
}

export async function setPushMessageNotifications(
  userId: string,
  enabled: boolean,
): Promise<string | null> {
  const { error } = await supabase
    .from("profiles")
    .update({ push_message_notifications: enabled })
    .eq("id", userId);

  return error?.message ?? null;
}

export async function setEmailPreferences(
  userId: string,
  prefs: { moderation?: boolean; bans?: boolean },
): Promise<string | null> {
  const update: Record<string, boolean> = {};
  if (prefs.moderation !== undefined) {
    update.email_moderation_notices = prefs.moderation;
  }
  if (prefs.bans !== undefined) update.email_ban_notices = prefs.bans;

  if (Object.keys(update).length === 0) return null;

  const { error } = await supabase
    .from("profiles")
    .update(update)
    .eq("id", userId);

  return error?.message ?? null;
}

export async function blockUser(targetId: string): Promise<string | null> {
  const { error } = await supabase.rpc("block_user", { p_target_id: targetId });
  return error?.message ?? null;
}

export async function unblockUser(targetId: string): Promise<string | null> {
  const { error } = await supabase.rpc("unblock_user", { p_target_id: targetId });
  return error?.message ?? null;
}

export type ProfileSummary = {
  id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
};

export type ClickConnections = {
  clicked: ProfileSummary[];
  clicking: ProfileSummary[];
};

function toSummary(row: Record<string, unknown>): ProfileSummary {
  return {
    id: String(row.id),
    username: String(row.username),
    display_name:
      typeof row.display_name === "string" ? row.display_name : null,
    avatar_url: typeof row.avatar_url === "string" ? row.avatar_url : null,
  };
}

/** Who this user clicked (outgoing) and who clicked them (incoming). */
export async function getClickConnections(
  userId: string,
): Promise<ClickConnections | null> {
  const [outgoing, incoming] = await Promise.all([
    supabase.from("user_clicks").select("target_id").eq("follower_id", userId),
    supabase.from("user_clicks").select("follower_id").eq("target_id", userId),
  ]);

  // Null means "couldn't load" so the UI keeps the last known good counts.
  if (outgoing.error || incoming.error) return null;

  const clickedIds = (outgoing.data ?? []).map((row) => row.target_id as string);
  const clickingIds = (incoming.data ?? []).map(
    (row) => row.follower_id as string,
  );
  const allIds = [...new Set([...clickedIds, ...clickingIds])];

  if (allIds.length === 0) return { clicked: [], clicking: [] };

  const { data, error } = await supabase
    .from("profiles")
    .select("id, username, display_name, avatar_url")
    .in("id", allIds);

  if (error) return null;

  const byId = new Map(
    (data ?? []).map((row) => [
      row.id as string,
      toSummary(row as Record<string, unknown>),
    ]),
  );

  return {
    clicked: clickedIds.flatMap((id) => byId.get(id) ?? []),
    clicking: clickingIds.flatMap((id) => byId.get(id) ?? []),
  };
}

export type BlockedProfile = {
  id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  blocked_at: string;
};

export async function listBlockedUsers(
  userId: string,
): Promise<BlockedProfile[]> {
  const { data, error } = await supabase
    .from("user_blocks")
    .select("blocked_id, created_at")
    .eq("blocker_id", userId)
    .order("created_at", { ascending: false });

  if (error || !data?.length) return [];

  const ids = data.map((row) => row.blocked_id as string);
  const profiles = await supabase
    .from("profiles")
    .select("id, username, display_name, avatar_url")
    .in("id", ids);

  const byId = new Map(
    (profiles.data ?? []).map((row) => [row.id as string, row]),
  );

  return data.flatMap((row) => {
    const profile = byId.get(row.blocked_id as string);
    if (!profile) return [];
    return [
      {
        id: profile.id as string,
        username: profile.username as string,
        display_name:
          typeof profile.display_name === "string" ? profile.display_name : null,
        avatar_url:
          typeof profile.avatar_url === "string" ? profile.avatar_url : null,
        blocked_at: String(row.created_at),
      },
    ];
  });
}
