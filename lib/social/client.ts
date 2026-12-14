import { supabase } from "@/lib/supabase/client";
import { compressAvatar } from "@/lib/avatar";

export type ProfileRow = {
  id: string;
  username: string;
  display_name: string | null;
  bio: string;
  avatar_url: string | null;
  created_at: string;
};

export type SocialState = {
  clicked: boolean;
  clickedYou: boolean;
  clickCount: number;
  clickedByCount: number;
};

const PROFILE_SELECT =
  "id, username, display_name, bio, avatar_url, created_at";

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

export async function getSocialState(targetId: string): Promise<SocialState> {
  const { data, error } = await supabase.rpc("social_state", {
    p_target_id: targetId,
  });

  if (error || !data) {
    return {
      clicked: false,
      clickedYou: false,
      clickCount: 0,
      clickedByCount: 0,
    };
  }

  const row = Array.isArray(data) ? data[0] : data;
  return {
    clicked: Boolean(row?.clicked),
    clickedYou: Boolean(row?.clicked_you),
    clickCount: Number(row?.click_count ?? 0),
    clickedByCount: Number(row?.clicked_by_count ?? 0),
  };
}

export async function toggleClick(targetId: string): Promise<boolean | null> {
  const { data, error } = await supabase.rpc("toggle_click", {
    p_target_id: targetId,
  });

  if (error) return null;
  return Boolean(data);
}
