/**
 * ForgeVyn Discovery Feed ranking — v2 ("interest + geo + exploration").
 *
 * Pure, dependency-light scoring: no ML model, no network calls. Every signal
 * collected by the feed (impressions with dwell time, skips, opens, play time,
 * completions, likes, saves, comments, shares, reports, "not interested",
 * "hide creator", recent feed history, viewer country/locale and per-country
 * game performance) feeds one transparent score:
 *
 *   score = engagement + quality + freshness + trending
 *           + interestAffinity + countryAffinity + creatorCountryMatch
 *           - repetitionPenalty - fatiguePenalty
 *           + explorationNoise(seed)
 *
 * The exploration noise is a deterministic Gumbel sample keyed by a per-load
 * refresh seed, so refreshing the feed (or pulling down to refresh) produces a
 * fresh but reproducible ordering that is still anchored to the viewer's
 * signals. A greedy diversity pass then spreads creators, templates and
 * hashtags apart, with an exploration/discovery slot every N cards.
 */

import { inferTemplateSlug } from "./template";

export type FeedCandidate = {
  id: string;
  title: string;
  description: string;
  hashtags: string[];
  thumbnail_url: string | null;
  game_code: string;
  ad_mode: string;
  likes_count: number;
  saves_count: number;
  created_at: string;
  template_slug: string | null;
  creator_id: string;
  creator_username: string | null;
  creator_avatar_url?: string | null;
  creator_country?: string | null;
  plays: number;
  active_play_seconds: number;
  replays: number;
  impressions: number;
  opens: number;
  skips: number;
  completions: number;
  comment_count: number;
  share_count: number;
  recent_plays: number;
  recent_active_seconds: number;
  recent_opens: number;
  recent_impressions: number;
  recent_skips: number;
  recent_completions: number;
  country_impressions: number;
  country_plays: number;
  country_completions: number;
  country_skips: number;
  country_active_seconds: number;
  country_likes: number;
  country_saves: number;
  report_count: number;
  spam_report_count: number;
  clickbait_report_count: number;
};

export type HighPlayEntry = {
  gameId: string;
  tags: string[];
  template: string | null;
  seconds: number;
  lastPlayedAt?: number;
  sessions?: number;
};

export type InteractionKind =
  | "impression"
  | "open"
  | "play"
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

export type ViewerInteraction = {
  gameId: string;
  kind: InteractionKind;
  /** Epoch milliseconds. */
  at: number;
  /** Seconds for play events, dwell milliseconds for impression/skip events. */
  value?: number;
  /** Optional metadata snapshot so interactions survive candidate reloads. */
  tags?: string[];
  template?: string | null;
  creatorId?: string;
};

export type ViewerSignals = {
  userId: string | null;
  country?: string | null;
  locale?: string | null;
  likedIds: ReadonlySet<string>;
  savedIds: ReadonlySet<string>;
  highPlay: HighPlayEntry[];
  seenIds: ReadonlySet<string>;
  /** Epoch ms when each game was last seen in the feed. */
  seenAt?: ReadonlyMap<string, number>;
  /** Server + local interaction history. */
  interactions?: ViewerInteraction[];
  /** Games already viewed in the current session (sunk on refresh). */
  sessionSeenIds?: ReadonlySet<string>;
  /** Interactions from the current session (weighted higher). */
  sessionInteractions?: ViewerInteraction[];
  hiddenGameIds?: ReadonlySet<string>;
  hiddenCreatorIds?: ReadonlySet<string>;
  /** Changes on every page load / pull-to-refresh. */
  refreshSeed?: string;
  now?: number;
};

export type RankedGame = FeedCandidate & {
  score: number;
  discovery: boolean;
};

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const INTERACTION_HALF_LIFE_DAYS = 14;
const MIN_INTERACTION_DECAY = 0.12;
const SESSION_INTERACTION_MULTIPLIER = 2.2;
const DISCOVERY_EVERY = 6;

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function log(value: number): number {
  return Math.log1p(Math.max(0, value));
}

function normalizeTag(tag: string): string {
  return tag.replace(/^#/, "").trim().toLowerCase();
}

function tagsOf(game: { hashtags?: string[] | null }): string[] {
  return (game.hashtags ?? [])
    .map(normalizeTag)
    .filter((tag) => tag.length > 0);
}

function templateOf(game: {
  template_slug?: string | null;
  game_code?: string;
}): string | null {
  if (game.template_slug) return game.template_slug;
  if (typeof game.game_code === "string" && game.game_code) {
    return inferTemplateSlug(game.game_code);
  }
  return null;
}

function ageInDays(createdAt: string, now: number): number {
  const created = Date.parse(createdAt);
  if (!Number.isFinite(created)) return 0;
  return Math.max(0, (now - created) / DAY_MS);
}

function freshnessOf(game: FeedCandidate, now: number): number {
  return Math.exp(-ageInDays(game.created_at, now) / 10);
}

function hash32(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** Stable unit-interval hash in (0, 1). */
function unitHash(value: string): number {
  return (hash32(value) + 0.5) / 4294967296;
}

/** Deterministic Gumbel(0, 1) sample — turns scores into a softmax ranking. */
function gumbelNoise(seed: string, gameId: string): number {
  const u = clamp(unitHash(`${seed}|${gameId}`), 1e-9, 1 - 1e-9);
  return -Math.log(-Math.log(u));
}

/** Games with enough spam/clickbait reports are hidden entirely. */
export function isReportSafe(game: FeedCandidate): boolean {
  if (game.clickbait_report_count >= 3) return false;
  if (game.spam_report_count >= 3) return false;
  if (game.report_count >= 6) return false;
  return true;
}

/** Below the hard cut-off, bad reports still cost reach. */
function reportMultiplier(game: FeedCandidate): number {
  const bad = game.spam_report_count + game.clickbait_report_count;
  const other = Math.max(0, game.report_count - bad);
  return 1 / (1 + 0.45 * bad + 0.08 * other);
}

function smooth(
  numerator: number,
  denominator: number,
  priorRate: number,
  priorCount: number,
): number {
  return (
    (Math.max(0, numerator) + priorRate * priorCount) /
    (Math.max(0, denominator) + priorCount)
  );
}

function interactionWeight(kind: InteractionKind, value: number): number {
  switch (kind) {
    case "like":
      return 3.0;
    case "unlike":
      return -2.2;
    case "save":
      return 3.6;
    case "unsave":
      return -1.6;
    case "comment":
      return 4.2;
    case "share":
      return 4.8;
    case "complete":
      return 1.4;
    case "play":
      return Math.min(4, Math.log1p(Math.max(0, value) / 30));
    case "open":
      return 1.4;
    case "impression":
      return value >= 4000 ? 0.4 : 0;
    case "skip":
      return -1.1;
    case "not_interested":
      return -7.0;
    case "hide_creator":
      return -6.0;
    case "report":
      return -6.0;
    default:
      return 0;
  }
}

type InterestProfile = {
  tags: Map<string, number>;
  templates: Map<string, number>;
  creators: Map<string, number>;
  tagIdf: Map<string, number>;
  totalPositive: number;
};

type GameMeta = {
  id: string;
  tags: string[];
  template: string | null;
  creatorId: string;
};

function buildProfile(
  candidates: FeedCandidate[],
  viewer: ViewerSignals,
  interactions: ViewerInteraction[],
  sessionInteractions: ViewerInteraction[],
  now: number,
): InterestProfile {
  const tags = new Map<string, number>();
  const templates = new Map<string, number>();
  const creators = new Map<string, number>();
  const tagIdf = new Map<string, number>();
  const byId = new Map<string, GameMeta>();

  let totalPositive = 0;

  // Document frequency for TF-IDF-style tag rarity weighting.
  const documentFrequency = new Map<string, number>();
  for (const game of candidates) {
    const meta: GameMeta = {
      id: game.id,
      tags: tagsOf(game),
      template: templateOf(game),
      creatorId: game.creator_id,
    };
    byId.set(game.id, meta);

    for (const tag of new Set(meta.tags)) {
      documentFrequency.set(tag, (documentFrequency.get(tag) ?? 0) + 1);
    }
  }

  const candidateCount = Math.max(1, candidates.length);
  const maxIdf = Math.log(1 + candidateCount);
  for (const [tag, df] of documentFrequency) {
    tagIdf.set(tag, Math.log(1 + candidateCount / (1 + df)) / Math.max(0.0001, maxIdf));
  }

  function addMeta(meta: GameMeta, amount: number) {
    if (amount === 0) return;

    for (const tag of meta.tags) {
      tags.set(tag, (tags.get(tag) ?? 0) + amount);
    }

    if (meta.template) {
      templates.set(meta.template, (templates.get(meta.template) ?? 0) + amount);
    }

    if (meta.creatorId) {
      creators.set(meta.creatorId, (creators.get(meta.creatorId) ?? 0) + amount);
    }
  }

  function resolveMeta(entry: ViewerInteraction): GameMeta | null {
    const known = byId.get(entry.gameId);
    if (known) return known;

    if (entry.tags || entry.template || entry.creatorId) {
      return {
        id: entry.gameId,
        tags: (entry.tags ?? []).map(normalizeTag).filter(Boolean),
        template: entry.template ?? null,
        creatorId: entry.creatorId ?? "",
      };
    }

    return null;
  }

  function addInteraction(entry: ViewerInteraction, sessionMultiplier: number) {
    const meta = resolveMeta(entry);
    if (!meta) return;

    const ageDays = Math.max(0, (now - entry.at) / DAY_MS);
    const decay = Math.max(
      MIN_INTERACTION_DECAY,
      Math.exp(-ageDays / INTERACTION_HALF_LIFE_DAYS),
    );
    const weight =
      interactionWeight(entry.kind, entry.value ?? 0) * decay * sessionMultiplier;
    if (weight === 0) return;

    if (weight > 0) totalPositive += weight;

    // "not interested" / "report" punish the whole feature cluster, but the
    // explicit hidden sets are handled separately so the game is excluded.
    addMeta(meta, weight);
  }

  for (const entry of interactions) addInteraction(entry, 1);
  for (const entry of sessionInteractions) {
    addInteraction(entry, SESSION_INTERACTION_MULTIPLIER);
  }

  // Legacy fallbacks for callers that only pass liked/saved/highPlay sets.
  const covered = new Set<string>();
  for (const entry of [...interactions, ...sessionInteractions]) {
    covered.add(`${entry.kind}:${entry.gameId}`);
  }

  for (const id of viewer.likedIds) {
    if (covered.has(`like:${id}`)) continue;
    const meta = byId.get(id);
    if (meta) {
      addMeta(meta, 3.0 * 0.7);
      totalPositive += 2.1;
    }
  }

  for (const id of viewer.savedIds) {
    if (covered.has(`save:${id}`)) continue;
    const meta = byId.get(id);
    if (meta) {
      addMeta(meta, 3.6 * 0.7);
      totalPositive += 2.5;
    }
  }

  for (const entry of viewer.highPlay) {
    if (covered.has(`play:${entry.gameId}`)) continue;
    const meta =
      byId.get(entry.gameId) ??
      (entry.tags.length > 0 || entry.template
        ? {
            id: entry.gameId,
            tags: entry.tags.map(normalizeTag).filter(Boolean),
            template: entry.template,
            creatorId: "",
          }
        : null);
    if (!meta) continue;

    const at = entry.lastPlayedAt ?? now;
    const ageDays = Math.max(0, (now - at) / DAY_MS);
    const decay = Math.max(
      MIN_INTERACTION_DECAY,
      Math.exp(-ageDays / INTERACTION_HALF_LIFE_DAYS),
    );
    const base = Math.min(2.2, 0.6 + entry.seconds / 240);
    addMeta(meta, base * decay);
    totalPositive += base * decay;
  }

  return { tags, templates, creators, tagIdf, totalPositive };
}

type GlobalBaselines = {
  playRate: number;
  likeRate: number;
  saveRate: number;
  completionRate: number;
  skipRate: number;
  avgHoldSeconds: number;
};

function computeBaselines(candidates: FeedCandidate[]): GlobalBaselines {
  let impressions = 0;
  let opens = 0;
  let plays = 0;
  let completions = 0;
  let skips = 0;
  let likes = 0;
  let saves = 0;
  let seconds = 0;

  for (const game of candidates) {
    const exposure = Math.max(game.impressions, game.opens, game.plays, 0);
    impressions += exposure;
    opens += Math.max(game.opens, 0);
    plays += Math.max(game.plays, 0);
    completions += Math.max(game.completions, 0);
    skips += Math.max(game.skips, 0);
    likes += Math.max(game.likes_count, 0);
    saves += Math.max(game.saves_count, 0);
    seconds += Math.max(game.active_play_seconds, 0);
  }

  return {
    playRate: clamp(smooth(plays, Math.max(impressions, opens), 0.25, 30), 0.05, 0.9),
    likeRate: clamp(smooth(likes, Math.max(impressions, plays), 0.04, 30), 0.005, 0.5),
    saveRate: clamp(smooth(saves, Math.max(impressions, plays), 0.03, 30), 0.003, 0.4),
    completionRate: clamp(smooth(completions, plays, 0.35, 20), 0.05, 0.95),
    skipRate: clamp(smooth(skips, Math.max(impressions, opens), 0.2, 30), 0.02, 0.8),
    avgHoldSeconds: clamp(plays > 0 ? seconds / plays : 30, 5, 600),
  };
}

function engagementScore(game: FeedCandidate): number {
  const plays = Math.max(0, game.plays);
  const seconds = Math.max(0, game.active_play_seconds);
  const replays = Math.max(0, game.replays);
  const completions = Math.max(0, game.completions);
  const averageHold = seconds / Math.max(1, plays);

  return (
    0.55 * log(plays) +
    1.1 * log(seconds / 30) +
    0.65 * log(replays) +
    0.85 * log(averageHold / 30) +
    0.75 * log(completions)
  );
}

function qualityScore(game: FeedCandidate, baselines: GlobalBaselines): number {
  const exposure = Math.max(game.impressions, game.opens, game.plays, 0);
  const impressions = Math.max(game.impressions, 0);
  const plays = Math.max(game.plays, 0);
  const averageHold = game.active_play_seconds / Math.max(1, plays);

  const likeRate = smooth(game.likes_count, exposure, baselines.likeRate, 25);
  const saveRate = smooth(game.saves_count, exposure, baselines.saveRate, 25);
  const commentRate = smooth(game.comment_count, exposure, 0.005, 25);
  const shareRate = smooth(game.share_count, exposure, 0.004, 25);
  const completionRate = smooth(game.completions, plays, baselines.completionRate, 15);
  const skipRate = smooth(game.skips, Math.max(impressions, 1), baselines.skipRate, 25);

  return (
    1.6 * (log(likeRate * 100) - log(baselines.likeRate * 100)) +
    1.3 * (log(saveRate * 100) - log(baselines.saveRate * 100)) +
    0.6 * (log(commentRate * 200) - log(1)) +
    0.7 * (log(shareRate * 250) - log(1)) +
    0.9 * (log(completionRate * 10) - log(baselines.completionRate * 10)) -
    1.5 * (skipRate - baselines.skipRate) * 3 +
    0.6 * (log(averageHold / 30) - log(baselines.avgHoldSeconds / 30))
  );
}

function trendingScore(game: FeedCandidate): number {
  const lifetimePlays = Math.max(0, game.plays);
  const recentPlays = Math.max(0, game.recent_plays);
  const recentSeconds = Math.max(0, game.recent_active_seconds);
  const recentImpressions = Math.max(0, game.recent_impressions);
  const recentSkips = Math.max(0, game.recent_skips);

  const velocity = recentPlays / (lifetimePlays + 12);
  const recentSkipRate = recentImpressions > 0 ? recentSkips / recentImpressions : 0;

  return clamp(
    0.75 * log(recentPlays) +
      0.55 * log(recentSeconds / 60) +
      0.9 * velocity -
      0.9 * Math.max(0, recentSkipRate - 0.25),
    0,
    2.6,
  );
}

function interestBoost(
  game: FeedCandidate,
  profile: InterestProfile,
): number {
  let boost = 0;

  for (const tag of tagsOf(game)) {
    const affinity = profile.tags.get(tag) ?? 0;
    if (affinity === 0) continue;
    const rarity = 0.55 + 0.45 * (profile.tagIdf.get(tag) ?? 0.5);
    boost += Math.sign(affinity) * Math.min(2.4, log(Math.abs(affinity))) * rarity * 0.6;
  }

  const template = templateOf(game);
  if (template) {
    const affinity = profile.templates.get(template) ?? 0;
    if (affinity !== 0) {
      boost += Math.sign(affinity) * Math.min(2.6, log(Math.abs(affinity))) * 0.85;
    }
  }

  const creatorAffinity = profile.creators.get(game.creator_id) ?? 0;
  if (creatorAffinity !== 0) {
    boost +=
      Math.sign(creatorAffinity) *
      Math.min(2.2, log(Math.abs(creatorAffinity))) *
      0.95;
  }

  return clamp(boost, -5.5, 5.5);
}

function countryBoost(
  game: FeedCandidate,
  viewer: ViewerSignals,
  baselines: GlobalBaselines,
): number {
  const country = (viewer.country ?? "").toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) return 0;

  const countryExposure = Math.max(game.country_impressions, game.country_plays);

  let boost = 0;

  if (countryExposure >= 3) {
    const countryPlayRate = smooth(game.country_plays, countryExposure, baselines.playRate, 8);
    const countryLikeRate = smooth(
      game.country_likes,
      Math.max(game.country_plays, 1),
      baselines.likeRate,
      10,
    );
    const countrySaveRate = smooth(
      game.country_saves,
      Math.max(game.country_plays, 1),
      baselines.saveRate,
      10,
    );
    const countryCompletion = smooth(
      game.country_completions,
      game.country_plays,
      baselines.completionRate,
      8,
    );
    const countrySkipRate = smooth(
      game.country_skips,
      Math.max(game.country_impressions, 1),
      baselines.skipRate,
      10,
    );

    boost +=
      1.5 * (log(countryPlayRate * 10) - log(baselines.playRate * 10)) +
      1.1 * (log(countryLikeRate * 100) - log(baselines.likeRate * 100)) +
      0.8 * (log(countrySaveRate * 100) - log(baselines.saveRate * 100)) +
      0.8 * (log(countryCompletion * 10) - log(baselines.completionRate * 10)) -
      1.0 * (countrySkipRate - baselines.skipRate) * 3;

    boost = clamp(boost, -1.5, 2.6);
  }

  // Local creator bonus: small, so it never overrides real engagement.
  if (
    game.creator_country &&
    game.creator_country.toUpperCase() === country
  ) {
    boost += 0.3;
  }

  return boost;
}

function repetitionPenalty(
  game: FeedCandidate,
  viewer: ViewerSignals,
  sessionSeen: ReadonlySet<string>,
  sessionSeenActive: boolean,
  now: number,
): number {
  let penalty = 0;

  if (sessionSeenActive && sessionSeen.has(game.id)) {
    penalty -= 7;
  }

  const seenAt = viewer.seenAt?.get(game.id);
  if (seenAt !== undefined) {
    const hours = Math.max(0, (now - seenAt) / HOUR_MS);
    if (hours < 48) {
      penalty -= 3.2 * Math.exp(-hours / 22);
    } else if (hours < 24 * 7) {
      penalty -= 0.5 * Math.exp(-(hours - 48) / (24 * 3));
    }
  } else if (viewer.seenIds.has(game.id)) {
    penalty -= 1.5;
  }

  if (viewer.likedIds.has(game.id) || viewer.savedIds.has(game.id)) {
    // Already-loved games are re-engagement candidates, not top-of-feed repeats.
    penalty -= 0.4;
  }

  return penalty;
}

function diversityPenalty(game: FeedCandidate, picked: FeedCandidate[]): number {
  let penalty = 0;
  const recent = picked.slice(-4);

  for (let index = 0; index < recent.length; index += 1) {
    const other = recent[index];
    const distance = recent.length - index;

    if (other.creator_id && other.creator_id === game.creator_id) {
      penalty += 2.6 / distance;
    }

    const otherTemplate = templateOf(other);
    const gameTemplate = templateOf(game);
    if (otherTemplate && gameTemplate && otherTemplate === gameTemplate) {
      penalty += 1.4 / distance;
    }

    const otherTags = new Set(tagsOf(other));
    let shared = 0;
    for (const tag of tagsOf(game)) {
      if (otherTags.has(tag)) shared += 1;
    }
    penalty += (0.45 * shared) / distance;
  }

  return penalty;
}

function isDiscoveryCandidate(
  game: FeedCandidate,
  hiddenGames: ReadonlySet<string>,
  hiddenCreators: ReadonlySet<string>,
  seenIds: ReadonlySet<string>,
  now: number,
): boolean {
  if (hiddenGames.has(game.id) || hiddenCreators.has(game.creator_id)) return false;
  if (seenIds.has(game.id) || !isReportSafe(game)) return false;
  return game.plays < 30 || ageInDays(game.created_at, now) <= 7;
}

function discoveryScore(
  game: FeedCandidate,
  profile: InterestProfile,
  baselines: GlobalBaselines,
  seed: string,
  now: number,
): number {
  return (
    2.2 * freshnessOf(game, now) +
    0.7 * qualityScore(game, baselines) +
    0.5 * interestBoost(game, profile) +
    0.6 * log(game.likes_count + game.saves_count) -
    0.3 * log(game.plays) +
    0.6 * gumbelNoise(`${seed}|discovery`, game.id)
  );
}

export function rankFeed(options: {
  candidates: FeedCandidate[];
  viewer: ViewerSignals;
  now?: number;
  discoveryEvery?: number;
}): RankedGame[] {
  const {
    candidates,
    viewer,
    now = viewer.now ?? Date.now(),
    discoveryEvery = DISCOVERY_EVERY,
  } = options;

  const seed = viewer.refreshSeed ?? "default";
  const interactions = viewer.interactions ?? [];
  const sessionInteractions = viewer.sessionInteractions ?? [];

  // Explicit negative controls + viewer-owned hides.
  const hiddenGames = new Set<string>(viewer.hiddenGameIds ?? []);
  const hiddenCreators = new Set<string>(viewer.hiddenCreatorIds ?? []);
  const reportedGames = new Set<string>();

  for (const entry of [...interactions, ...sessionInteractions]) {
    if (entry.kind === "not_interested") hiddenGames.add(entry.gameId);
    if (entry.kind === "hide_creator" && entry.creatorId) {
      hiddenCreators.add(entry.creatorId);
    }
    if (entry.kind === "report") reportedGames.add(entry.gameId);
  }

  const eligible = candidates.filter(
    (game) =>
      isReportSafe(game) &&
      !hiddenGames.has(game.id) &&
      !reportedGames.has(game.id) &&
      !hiddenCreators.has(game.creator_id),
  );

  if (eligible.length === 0) return [];

  const profile = buildProfile(
    eligible,
    viewer,
    interactions,
    sessionInteractions,
    now,
  );
  const baselines = computeBaselines(eligible);

  const hasHistory =
    profile.totalPositive > 0.5 ||
    viewer.likedIds.size > 0 ||
    viewer.savedIds.size > 0 ||
    viewer.highPlay.length > 0;

  const freshnessWeight = hasHistory ? 0.45 : 0.8;
  const temperature = hasHistory ? 0.55 : 0.95;

  // If every candidate was already seen this session (tiny catalog), reset the
  // session penalty so a refresh can still surface a fresh ordering.
  const sessionSeen = viewer.sessionSeenIds ?? new Set<string>();
  const sessionSeenActive =
    sessionSeen.size > 0 && eligible.some((game) => !sessionSeen.has(game.id));

  const scored: Array<RankedGame & { baseScore: number }> = eligible.map((game) => {
    const engagement = engagementScore(game);
    const quality = qualityScore(game, baselines);
    const freshness = freshnessOf(game, now);
    const trending = trendingScore(game);
    const interest = interestBoost(game, profile);
    const country = countryBoost(game, viewer, baselines);
    const repetition = repetitionPenalty(game, viewer, sessionSeen, sessionSeenActive, now);

    const ageDays = ageInDays(game.created_at, now);
    const newGameBonus =
      !viewer.seenIds.has(game.id) && ageDays <= 3 && game.plays < 100 ? 0.55 : 0;

    const noise = temperature * gumbelNoise(seed, game.id);

    const rawScore =
      0.55 * engagement +
      1.0 * quality +
      freshnessWeight * freshness +
      0.7 * trending +
      interest +
      country +
      repetition +
      newGameBonus +
      noise;

    const finalScore = rawScore * reportMultiplier(game);

    return {
      ...game,
      score: finalScore,
      baseScore: finalScore,
      discovery: false,
    };
  });

  scored.sort(
    (a, b) =>
      b.baseScore - a.baseScore ||
      hash32(`${seed}|${b.id}`) - hash32(`${seed}|${a.id}`),
  );

  const discoveryPool =
    discoveryEvery > 0
      ? scored
          .filter((game) =>
            isDiscoveryCandidate(
              game,
              hiddenGames,
              hiddenCreators,
              viewer.seenIds,
              now,
            ),
          )
          .map((game) => ({
            game,
            score: discoveryScore(game, profile, baselines, seed, now),
          }))
          .sort((a, b) => b.score - a.score)
          .map((entry) => entry.game)
      : [];

  const remaining = [...scored];
  const used = new Set<string>();
  const result: RankedGame[] = [];
  let discoveryIndex = 0;

  function pickDiscovery(): RankedGame | null {
    while (discoveryIndex < discoveryPool.length) {
      const candidate = discoveryPool[discoveryIndex];
      discoveryIndex += 1;
      if (!used.has(candidate.id)) {
        return { ...candidate, discovery: true };
      }
    }
    return null;
  }

  function pickBest(): RankedGame | null {
    if (remaining.length === 0) return null;

    const lookAhead = Math.min(remaining.length, 12);
    let bestIndex = 0;
    let bestAdjusted = -Infinity;

    for (let index = 0; index < lookAhead; index += 1) {
      const candidate = remaining[index];
      const adjusted =
        candidate.baseScore - diversityPenalty(candidate, result);
      if (adjusted > bestAdjusted) {
        bestAdjusted = adjusted;
        bestIndex = index;
      }
    }

    const [picked] = remaining.splice(bestIndex, 1);
    return picked ? { ...picked, discovery: false } : null;
  }

  while (remaining.length > 0) {
    let pick: RankedGame | null = null;

    if (
      result.length > 0 &&
      discoveryEvery > 0 &&
      (result.length + 1) % discoveryEvery === 0
    ) {
      const discovery = pickDiscovery();
      if (discovery) pick = discovery;
    }

    if (!pick) pick = pickBest();
    if (!pick) break;

    used.add(pick.id);
    result.push(pick);
  }

  return result;
}
