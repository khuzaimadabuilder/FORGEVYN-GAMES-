import { supabase } from "@/lib/supabase/client";
import { loadLocalSeenMap } from "./history";
import {
  rankAll,
  type FeedCandidate,
  type FypDebug,
  type FypDecision,
  type FypState,
  type HighPlayEntry,
  type RankedGame,
  type ViewerInteraction,
  type ViewerSignals,
} from "./fyp";
import {
  appendLocalHidden,
  appendLocalInteraction,
  detectFeedDevice,
  getOrCreateAnonId,
  loadLocalFeedState,
} from "./signals";

export type FeedContext = {
  country: string | null;
  locale: string | null;
  timezone: string | null;
};

export type FeedLoadOptions = {
  /** Changes on every page load / pull-to-refresh. */
  refreshSeed?: string;
  sessionId?: string;
  /** Games already viewed in the current session. */
  sessionSeenIds?: string[];
  /** Interactions from the current session (weighted higher). */
  sessionInteractions?: ViewerInteraction[];
  source?: string;
};

export type FeedLoadResult = {
  /** All eligible candidate games; the FYP selector picks from this pool. */
  candidates: FeedCandidate[];
  /** Unseen-first full list, used by Search and as an offline fallback. */
  games: RankedGame[];
  /** Viewer signals merged from Supabase + this browser. */
  viewer: ViewerSignals;
  likedIds: string[];
  savedIds: string[];
  seenIds: string[];
  seenAt: Map<string, number>;
  usedFallback: boolean;
  country: string | null;
  locale: string | null;
  anonId: string;
  refreshSeed: string;
  signalsUsed: boolean;
};

export type FeedEventType =
  | "impression"
  | "open"
  | "play_time"
  | "complete"
  | "like"
  | "unlike"
  | "save"
  | "unsave"
  | "comment"
  | "share"
  | "skip"
  | "not_interested"
  | "hide_creator"
  | "report";

export type TrackFeedEventInput = {
  userId: string | null;
  gameId: string;
  gameMeta?: {
    tags?: string[];
    template?: string | null;
    creatorId?: string;
  };
  type: FeedEventType;
  /** Seconds for play_time, dwell milliseconds for impression/skip. */
  value?: number;
  rankPosition?: number;
  sessionId?: string;
  refreshSeed?: string;
  source?: string;
};

type CandidateRow = Record<string, unknown> & {
  creator?: { username: string } | { username: string }[] | null;
};

type ServerSignalRow = {
  gameId?: unknown;
  at?: unknown;
  count?: unknown;
  lastAt?: unknown;
  sessions?: unknown;
  seconds?: unknown;
  maxSeconds?: unknown;
  lastPlayedAt?: unknown;
  seenAt?: unknown;
  type?: unknown;
  dwellMs?: unknown;
  value?: unknown;
};

type ServerSignals = {
  authenticated?: boolean;
  country?: string | null;
  locale?: string | null;
  timezone?: string | null;
  likes?: ServerSignalRow[];
  saves?: ServerSignalRow[];
  comments?: ServerSignalRow[];
  plays?: ServerSignalRow[];
  history?: ServerSignalRow[];
  events?: ServerSignalRow[];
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

function timestampValue(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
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
    category: typeof row.category === "string" ? row.category : null,
    creator_id: stringValue(row.creator_id),
    creator_username:
      typeof row.creator_username === "string"
        ? row.creator_username
        : (creatorRow?.username ?? null),
    creator_country:
      typeof row.creator_country === "string" ? row.creator_country : null,
    plays: numberValue(row.plays),
    active_play_seconds: numberValue(row.active_play_seconds),
    replays: numberValue(row.replays),
    impressions: numberValue(row.impressions),
    opens: numberValue(row.opens),
    skips: numberValue(row.skips),
    completions: numberValue(row.completions),
    comment_count: numberValue(row.comment_count),
    share_count: numberValue(row.share_count),
    recent_plays: numberValue(row.recent_plays),
    recent_active_seconds: numberValue(row.recent_active_seconds),
    recent_opens: numberValue(row.recent_opens),
    recent_impressions: numberValue(row.recent_impressions),
    recent_skips: numberValue(row.recent_skips),
    recent_completions: numberValue(row.recent_completions),
    country_impressions: numberValue(row.country_impressions),
    country_plays: numberValue(row.country_plays),
    country_completions: numberValue(row.country_completions),
    country_skips: numberValue(row.country_skips),
    country_active_seconds: numberValue(row.country_active_seconds),
    country_likes: numberValue(row.country_likes),
    country_saves: numberValue(row.country_saves),
    report_count: numberValue(row.report_count),
    spam_report_count: numberValue(row.spam_report_count),
    clickbait_report_count: numberValue(row.clickbait_report_count),
  };
}

let cachedContext: Promise<FeedContext> | null = null;

/** Country + locale hints from the edge, with browser fallbacks. */
export function getFeedContext(): Promise<FeedContext> {
  if (!cachedContext) {
    cachedContext = fetchFeedContext();
  }
  return cachedContext;
}

async function fetchFeedContext(): Promise<FeedContext> {
  let server: Partial<FeedContext> = {};

  try {
    const response = await fetch("/api/feed/context", { cache: "no-store" });
    if (response.ok) {
      server = (await response.json()) as Partial<FeedContext>;
    }
  } catch {
    // Offline or blocked: browser hints still work.
  }

  const locale =
    (typeof server.locale === "string" && server.locale) ||
    (typeof navigator !== "undefined" ? navigator.language : null) ||
    null;

  const timezone =
    (typeof server.timezone === "string" && server.timezone) ||
    (typeof Intl !== "undefined"
      ? Intl.DateTimeFormat().resolvedOptions().timeZone
      : null) ||
    null;

  let country =
    typeof server.country === "string" ? server.country.toUpperCase() : null;

  if (!country && locale) {
    try {
      const region = new Intl.Locale(locale).region ?? null;
      if (region) country = region.toUpperCase();
    } catch {
      // Older browsers without Intl.Locale.
    }
  }

  if (!country || !/^[A-Z]{2}$/.test(country) || country === "XX" || country === "T1") {
    country = null;
  }

  return { country, locale, timezone };
}

/** Fallback for installs that have not applied supabase/feed-algorithm.sql. */
async function fallbackCandidates(): Promise<FeedCandidate[]> {
  const { data, error } = await supabase
    .from("games")
    .select(
      "id, title, description, hashtags, thumbnail_url, game_code, ad_mode, likes_count, saves_count, created_at, creator_id, template_slug, creator:profiles!games_creator_id_fkey(username)",
    )
    .eq("status", "published")
    .eq("is_published", true)
    .eq("is_banned", false)
    .eq("aspect_ratio", "9:16")
    .order("created_at", { ascending: false });

  if (error || !data) return [];

  return (data as CandidateRow[]).map((row) => toCandidate(row));
}

async function loadCandidates(
  context: FeedContext,
): Promise<{ candidates: FeedCandidate[]; usedFallback: boolean }> {
  const withGeo = await supabase.rpc("feed_candidates", {
    p_country: context.country,
    p_locale: context.locale,
  });

  if (!withGeo.error && Array.isArray(withGeo.data)) {
    return {
      candidates: (withGeo.data as CandidateRow[]).map((row) => toCandidate(row)),
      usedFallback: false,
    };
  }

  // Older feed_candidates() without geo args.
  const plain = await supabase.rpc("feed_candidates");
  if (!plain.error && Array.isArray(plain.data)) {
    return {
      candidates: (plain.data as CandidateRow[]).map((row) => toCandidate(row)),
      usedFallback: false,
    };
  }

  return { candidates: await fallbackCandidates(), usedFallback: true };
}

async function loadServerSignals(anonId: string): Promise<ServerSignals | null> {
  try {
    const { data, error } = await supabase.rpc("viewer_feed_signals", {
      p_anon_id: anonId || null,
    });
    if (error || !data || typeof data !== "object") return null;
    return data as ServerSignals;
  } catch {
    return null;
  }
}

/** Legacy viewer-data query used before feed-algorithm.sql is applied. */
async function loadLegacyViewerData(userId: string): Promise<{
  likedIds: string[];
  savedIds: string[];
  highPlay: HighPlayEntry[];
  seenIds: string[];
}> {
  const [likes, saves, sessions, history] = await Promise.all([
    supabase.from("game_likes").select("game_id, created_at").eq("user_id", userId),
    supabase.from("saved_games").select("game_id, created_at").eq("user_id", userId),
    supabase
      .from("game_play_sessions")
      .select(
        "game_id, last_active_seconds, updated_at, game:games!inner(hashtags, template_slug, game_code)",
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
      lastPlayedAt: timestampValue(row.updated_at),
    });
  }

  return {
    likedIds: (likes.data ?? []).map((row) => stringValue(row.game_id)),
    savedIds: (saves.data ?? []).map((row) => stringValue(row.game_id)),
    highPlay,
    seenIds: (history.data ?? []).map((row) => stringValue(row.game_id)),
  };
}

function eventKind(value: unknown): ViewerInteraction["kind"] | null {
  switch (value) {
    case "impression":
    case "open":
    case "complete":
    case "like":
    case "unlike":
    case "save":
    case "unsave":
    case "comment":
    case "share":
    case "skip":
    case "not_interested":
    case "hide_creator":
    case "report":
      return value;
    case "play_time":
      return "play";
    default:
      return null;
  }
}

type MergedViewer = {
  interactions: ViewerInteraction[];
  likedIds: Set<string>;
  savedIds: Set<string>;
  highPlay: HighPlayEntry[];
  seenAt: Map<string, number>;
  hiddenGameIds: Set<string>;
  hiddenCreatorIds: Set<string>;
  signalsUsed: boolean;
};

function mergeViewerSignals(
  userId: string | null,
  candidates: FeedCandidate[],
  server: ServerSignals | null,
  legacy: Awaited<ReturnType<typeof loadLegacyViewerData>> | null,
): MergedViewer {
  const byId = new Map(candidates.map((game) => [game.id, game]));
  const local = loadLocalFeedState();
  const localSeen = loadLocalSeenMap();

  const interactions: ViewerInteraction[] = [];
  const eventKeys = new Set<string>();
  const likedIds = new Set<string>();
  const savedIds = new Set<string>();
  const highPlay: HighPlayEntry[] = [];
  const seenAt = new Map<string, number>(localSeen);
  const hiddenGameIds = new Set<string>(local.hiddenGameIds);
  const hiddenCreatorIds = new Set<string>(local.hiddenCreatorIds);

  const metaFor = (gameId: string) => {
    const game = byId.get(gameId);
    return {
      tags: game?.hashtags,
      template: game?.template_slug ?? null,
      creatorId: game?.creator_id,
    };
  };

  function pushInteraction(entry: ViewerInteraction) {
    const meta = metaFor(entry.gameId);
    interactions.push({
      ...entry,
      tags: entry.tags ?? meta.tags,
      template: entry.template ?? meta.template,
      creatorId: entry.creatorId ?? meta.creatorId,
    });

    if (entry.kind === "not_interested") hiddenGameIds.add(entry.gameId);
    if (entry.kind === "hide_creator" && (entry.creatorId ?? meta.creatorId)) {
      hiddenCreatorIds.add((entry.creatorId ?? meta.creatorId) as string);
    }
  }

  const localTimestamps = new Map<string, number[]>();
  const rememberLocal = (entry: ViewerInteraction) => {
    const key = `${entry.kind}:${entry.gameId}`;
    const list = localTimestamps.get(key) ?? [];
    list.push(entry.at);
    localTimestamps.set(key, list);
  };
  const matchesLocal = (kind: string, gameId: string, at: number) => {
    const list = localTimestamps.get(`${kind}:${gameId}`);
    if (!list) return false;
    return list.some((timestamp) => Math.abs(timestamp - at) < 15000);
  };

  // Local log (anonymous viewers, plus instant session feedback).
  for (const entry of local.interactions) {
    interactions.push(entry);
    eventKeys.add(`${entry.kind}:${entry.gameId}`);
    rememberLocal(entry);

    if (entry.kind === "like") likedIds.add(entry.gameId);
    if (entry.kind === "unlike") likedIds.delete(entry.gameId);
    if (entry.kind === "save") savedIds.add(entry.gameId);
    if (entry.kind === "unsave") savedIds.delete(entry.gameId);
    if (entry.kind === "not_interested") hiddenGameIds.add(entry.gameId);
    if (entry.kind === "hide_creator" && entry.creatorId) {
      hiddenCreatorIds.add(entry.creatorId);
    }
  }

  if (server) {
    for (const row of server.likes ?? []) {
      const gameId = stringValue(row.gameId);
      if (!gameId) continue;
      likedIds.add(gameId);
      if (!eventKeys.has(`like:${gameId}`)) {
        pushInteraction({ gameId, kind: "like", at: timestampValue(row.at) });
        eventKeys.add(`like:${gameId}`);
      }
    }

    for (const row of server.saves ?? []) {
      const gameId = stringValue(row.gameId);
      if (!gameId) continue;
      savedIds.add(gameId);
      if (!eventKeys.has(`save:${gameId}`)) {
        pushInteraction({ gameId, kind: "save", at: timestampValue(row.at) });
        eventKeys.add(`save:${gameId}`);
      }
    }

    for (const row of server.comments ?? []) {
      const gameId = stringValue(row.gameId);
      if (!gameId) continue;
      if (!eventKeys.has(`comment:${gameId}`)) {
        pushInteraction({
          gameId,
          kind: "comment",
          at: timestampValue(row.lastAt),
        });
        eventKeys.add(`comment:${gameId}`);
      }
    }

    for (const row of server.plays ?? []) {
      const gameId = stringValue(row.gameId);
      if (!gameId) continue;

      const seconds = numberValue(row.seconds);
      const sessions = Math.max(1, numberValue(row.sessions));
      const lastPlayedAt = timestampValue(row.lastPlayedAt);
      const game = byId.get(gameId);

      highPlay.push({
        gameId,
        tags: game?.hashtags ?? [],
        template: game?.template_slug ?? null,
        seconds,
        lastPlayedAt,
        sessions,
      });

      if (!eventKeys.has(`play:${gameId}`)) {
        pushInteraction({
          gameId,
          kind: "play",
          at: lastPlayedAt,
          value: seconds + Math.max(0, sessions - 1) * 45,
        });
        eventKeys.add(`play:${gameId}`);
      }
    }

    for (const row of server.events ?? []) {
      const gameId = stringValue(row.gameId);
      const kind = eventKind(row.type);
      if (!gameId || !kind) continue;

      const at = timestampValue(row.at);
      const meta = metaFor(gameId);

      // The same event may already be in the local log for anonymous viewers.
      if (matchesLocal(kind, gameId, at)) continue;

      if (kind === "play") {
        pushInteraction({
          gameId,
          kind,
          at,
          value: numberValue(row.value),
          tags: meta.tags,
          template: meta.template,
          creatorId: meta.creatorId,
        });
        eventKeys.add(`play:${gameId}`);
        continue;
      }

      if (kind === "impression" || kind === "skip") {
        pushInteraction({
          gameId,
          kind,
          at,
          value: numberValue(row.dwellMs),
          tags: meta.tags,
          template: meta.template,
          creatorId: meta.creatorId,
        });
        continue;
      }

      pushInteraction({
        gameId,
        kind,
        at,
        tags: meta.tags,
        template: meta.template,
        creatorId: meta.creatorId,
      });
      eventKeys.add(`${kind}:${gameId}`);

      if (kind === "like") likedIds.add(gameId);
      if (kind === "unlike") likedIds.delete(gameId);
      if (kind === "save") savedIds.add(gameId);
      if (kind === "unsave") savedIds.delete(gameId);
    }

    for (const row of server.history ?? []) {
      const gameId = stringValue(row.gameId);
      if (!gameId) continue;
      const at = timestampValue(row.seenAt);
      const previous = seenAt.get(gameId) ?? 0;
      if (at > previous) seenAt.set(gameId, at);
    }
  } else if (legacy) {
    for (const id of legacy.likedIds) likedIds.add(id);
    for (const id of legacy.savedIds) savedIds.add(id);
    for (const entry of legacy.highPlay) highPlay.push(entry);
    for (const id of legacy.seenIds) {
      if (!seenAt.has(id)) seenAt.set(id, Date.now());
    }
  }

  return {
    interactions,
    likedIds,
    savedIds,
    highPlay,
    seenAt,
    hiddenGameIds,
    hiddenCreatorIds,
    signalsUsed: Boolean(server),
  };
}

/** Load candidates + viewer signals, then produce the ranked feed order. */
export async function loadFeed(
  userId: string | null,
  options: FeedLoadOptions = {},
): Promise<FeedLoadResult> {
  const context = await getFeedContext();
  const anonId = getOrCreateAnonId();
  const refreshSeed = options.refreshSeed ?? "default";

  const [{ candidates, usedFallback }, serverSignals] = await Promise.all([
    loadCandidates(context),
    loadServerSignals(anonId),
  ]);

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

  const legacy =
    userId && !serverSignals ? await loadLegacyViewerData(userId) : null;

  const merged = mergeViewerSignals(userId, withAvatars, serverSignals, legacy);

  const viewer: ViewerSignals = {
    userId,
    country: context.country ?? serverSignals?.country ?? null,
    locale: context.locale ?? serverSignals?.locale ?? null,
    likedIds: merged.likedIds,
    savedIds: merged.savedIds,
    highPlay: merged.highPlay,
    seenIds: new Set(merged.seenAt.keys()),
    seenAt: merged.seenAt,
    interactions: merged.interactions,
    sessionInteractions: options.sessionInteractions ?? [],
    hiddenGameIds: merged.hiddenGameIds,
    hiddenCreatorIds: merged.hiddenCreatorIds,
    refreshSeed,
  };

  // Search and non-feed callers still receive a complete, unseen-first list.
  // The feed itself uses FypSelector to pick one card at a time.
  const games = rankAll({
    candidates: withAvatars,
    viewer,
    seenAt: merged.seenAt,
    sessionSeenIds: new Set(options.sessionSeenIds ?? []),
    seed: refreshSeed,
    now: Date.now(),
  });

  return {
    candidates: withAvatars,
    games,
    viewer,
    likedIds: [...merged.likedIds],
    savedIds: [...merged.savedIds],
    seenIds: [...merged.seenAt.keys()],
    seenAt: merged.seenAt,
    usedFallback,
    country: viewer.country ?? null,
    locale: viewer.locale ?? null,
    anonId,
    refreshSeed,
    signalsUsed: merged.signalsUsed,
  };
}

export type FypServerSelectRequest = {
  userId?: string | null;
  candidates: FeedCandidate[];
  /** Persistent seen ids (feed_history / localStorage). */
  seenGameIds: string[];
  /** Games already shown in this tab session. */
  sessionSeenIds: string[];
  seenAt: Record<string, number>;
  viewer: {
    likedIds: string[];
    savedIds: string[];
    highPlay: HighPlayEntry[];
    interactions: ViewerInteraction[];
    sessionInteractions: ViewerInteraction[];
    hiddenGameIds: string[];
    hiddenCreatorIds: string[];
    country?: string | null;
    locale?: string | null;
  };
  seed: string;
  step?: number;
  discoveryEvery?: number;
  mixEvery?: number;
  initialState?: FypState;
};

export type FypServerSelectResponse = {
  decision: FypDecision;
  state: FypState;
  debug: FypDebug;
};

/**
 * Ask the server-side selector for the next slot. The server receives the
 * viewer identity + persistent/session seen ids, so it never recommends a
 * game that was already seen when unseen games are still available.
 * Returns null if the endpoint is unavailable; the local selector then drives.
 */
export async function requestFypPick(
  input: FypServerSelectRequest,
): Promise<FypServerSelectResponse | null> {
  try {
    const response = await fetch("/api/feed/select", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
      cache: "no-store",
    });

    if (!response.ok) return null;

    const data = (await response.json()) as FypServerSelectResponse;
    if (!data?.decision?.gameId || !data?.state) return null;
    return data;
  } catch {
    return null;
  }
}

/** Batched write from the feed page when cards are actually shown. */
export async function recordFeedViews(
  userId: string,
  gameIds: string[],
): Promise<void> {
  if (gameIds.length === 0) return;

  await supabase.rpc("record_feed_view", { p_game_ids: gameIds });
}

/**
 * Fire-and-forget interaction tracking.
 *
 * Anonymous viewers are logged locally so refresh keeps personalizing even
 * before/without the server migration; signed-in viewers are persisted through
 * record_feed_event(). Hidden games/creators are always stored locally too.
 */
export function trackFeedEvent(input: TrackFeedEventInput): void {
  const at = Date.now();
  const kind: ViewerInteraction["kind"] =
    input.type === "play_time" ? "play" : input.type;

  if (input.type === "not_interested") {
    appendLocalHidden({ gameId: input.gameId });
  } else if (input.type === "hide_creator" && input.gameMeta?.creatorId) {
    appendLocalHidden({ creatorId: input.gameMeta.creatorId });
  }

  if (!input.userId) {
    appendLocalInteraction({
      gameId: input.gameId,
      kind,
      at,
      value: input.value,
      tags: input.gameMeta?.tags,
      template: input.gameMeta?.template ?? null,
      creatorId: input.gameMeta?.creatorId,
    });
  }

  void (async () => {
    try {
      const context = await getFeedContext();
      const dwellMs =
        input.type === "impression" || input.type === "skip"
          ? Math.round(Math.max(0, input.value ?? 0))
          : 0;
      const seconds =
        input.type === "play_time"
          ? Math.round(Math.max(0, input.value ?? 0))
          : 0;

      await supabase.rpc("record_feed_event", {
        p_game_id: input.gameId,
        p_event_type: input.type,
        p_anon_id: getOrCreateAnonId() || null,
        p_dwell_ms: dwellMs,
        p_value: seconds,
        p_country_code: context.country,
        p_locale: context.locale,
        p_timezone: context.timezone,
        p_device: detectFeedDevice(),
        p_session_id: input.sessionId ?? null,
        p_rank_position: input.rankPosition ?? null,
        p_refresh_seed: input.refreshSeed ?? null,
        p_source: input.source ?? "feed",
      });
    } catch {
      // Analytics are best-effort and must never break playback.
    }
  })();
}
