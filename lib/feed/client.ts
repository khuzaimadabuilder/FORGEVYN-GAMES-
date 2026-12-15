import { supabase } from "@/lib/supabase/client";
import { loadLocalSeen } from "./history";
import { rankFeed, type FeedCandidate, type HighPlayEntry } from "./ranking";

export type FeedLoadResult = {
  games: FeedCandidate[];
  likedIds: string[];
  savedIds: string[];
  seenIds: string[];
  usedFallback: boolean;
};

type CandidateRow = Record<string, unknown> & {
  creator?: { username: string } | { username: string }[] | null;
};

function numberValue(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function tagList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((tag): tag is string => typeof tag === "string")
    : [];
}

function toCandidate(row: CandidateRow): FeedCandidate {
  const creator = row.creator;
  const creatorRow = Array.isArray(creator) ? creator[0] : creator;

  return {
    id: stringValue(row.id),
    title: stringValue(row.title),
    description: stringValue(row.description),
    hashtags: tagList(row.hashtags),
    thumbnail_url: typeof row.thumbnail_url === "string" ? row.thumbnail_url : null,
    game_code: stringValue(row.game_code),
    ad_mode: stringValue(row.ad_mode) || "normal",
    likes_count: numberValue(row.likes_count),
    saves_count: numberValue(row.saves_count),
    created_at: stringValue(row.created_at),
    template_slug:
      typeof row.template_slug === "string" ? row.template_slug : null,
    creator_id: stringValue(row.creator_id),
    creator_username:
      typeof row.creator_username === "string"
        ? row.creator_username
        : (creatorRow?.username ?? null),
    plays: numberValue(row.plays),
    active_play_seconds: numberValue(row.active_play_seconds),
    replays: numberValue(row.replays),
    report_count: numberValue(row.report_count),
    spam_report_count: numberValue(row.spam_report_count),
    clickbait_report_count: numberValue(row.clickbait_report_count),
  };
}

/** Fallback for installs that have not applied supabase/discovery-feed.sql. */
async function fallbackCandidates(): Promise<FeedCandidate[]> {
  const { data, error } = await supabase
    .from("games")
    .select(
      "id, title, description, hashtags, thumbnail_url, game_code, ad_mode, likes_count, saves_count, created_at, creator_id, creator:profiles!games_creator_id_fkey(username)",
    )
    .eq("status", "published")
    .eq("is_published", true)
    .eq("is_banned", false)
    .eq("aspect_ratio", "9:16")
    .order("created_at", { ascending: false });

  if (error || !data) return [];

  return (data as CandidateRow[]).map((row) => toCandidate(row));
}

async function loadViewerData(userId: string): Promise<{
  likedIds: string[];
  savedIds: string[];
  highPlay: HighPlayEntry[];
  seenIds: string[];
}> {
  const [likes, saves, sessions, history] = await Promise.all([
    supabase.from("game_likes").select("game_id").eq("user_id", userId),
    supabase.from("saved_games").select("game_id").eq("user_id", userId),
    supabase
      .from("game_play_sessions")
      .select(
        "game_id, last_active_seconds, game:games!inner(hashtags, template_slug, game_code)",
      )
      .eq("user_id", userId)
      .gte("last_active_seconds", 10)
      .order("last_active_seconds", { ascending: false })
      .limit(30),
    supabase
      .from("feed_history")
      .select("game_id, seen_at")
      .eq("user_id", userId)
      .order("seen_at", { ascending: false })
      .limit(100),
  ]);

  const highPlay: HighPlayEntry[] = [];

  for (const row of sessions.data ?? []) {
    const game = Array.isArray(row.game) ? row.game[0] : row.game;
    if (!game) continue;

    highPlay.push({
      gameId: stringValue(row.game_id),
      tags: tagList(game.hashtags),
      template: typeof game.template_slug === "string" ? game.template_slug : null,
      seconds: numberValue(row.last_active_seconds),
    });
  }

  return {
    likedIds: (likes.data ?? []).map((row) => stringValue(row.game_id)),
    savedIds: (saves.data ?? []).map((row) => stringValue(row.game_id)),
    highPlay,
    seenIds: (history.data ?? []).map((row) => stringValue(row.game_id)),
  };
}

/** Load candidates + viewer signals, then produce the ranked feed order once. */
export async function loadFeed(userId: string | null): Promise<FeedLoadResult> {
  const rpc = await supabase.rpc("feed_candidates");
  const usedFallback = Boolean(rpc.error) || !Array.isArray(rpc.data);
  const candidates = usedFallback
    ? await fallbackCandidates()
    : (rpc.data as CandidateRow[]).map((row) => toCandidate(row));

  const creatorIds = [
    ...new Set(candidates.map((game) => game.creator_id).filter(Boolean)),
  ];
  const avatarById = new Map<string, string | null>();

  if (creatorIds.length > 0) {
    const { data: creators } = await supabase
      .from("profiles")
      .select("id, avatar_url")
      .in("id", creatorIds);

    for (const row of creators ?? []) {
      avatarById.set(
        row.id as string,
        typeof row.avatar_url === "string" ? row.avatar_url : null,
      );
    }
  }

  const withAvatars = candidates.map((game) => ({
    ...game,
    creator_avatar_url: avatarById.get(game.creator_id) ?? null,
  }));

  const viewerData = userId ? await loadViewerData(userId) : null;
  const localSeen = loadLocalSeen();
  const seenIds = new Set<string>([
    ...localSeen,
    ...(viewerData?.seenIds ?? []),
  ]);

  const games = rankFeed({
    candidates: withAvatars,
    viewer: {
      userId,
      likedIds: new Set(viewerData?.likedIds ?? []),
      savedIds: new Set(viewerData?.savedIds ?? []),
      highPlay: viewerData?.highPlay ?? [],
      seenIds,
    },
  });

  return {
    games,
    likedIds: viewerData?.likedIds ?? [],
    savedIds: viewerData?.savedIds ?? [],
    seenIds: [...seenIds],
    usedFallback,
  };
}

/** Batched write from the feed page when cards are actually shown. */
export async function recordFeedViews(
  userId: string,
  gameIds: string[],
): Promise<void> {
  if (gameIds.length === 0) return;

  await supabase.rpc("record_feed_view", { p_game_ids: gameIds });
}
