/**
 * ForgeVyn FYP engine (v3) — strict unseen-first, scroll-by-scroll selection.
 *
 * RULES ENFORCED HERE
 * -------------------
 * 1. Eligibility: published, non-banned, strict 9:16, below severe report
 *    thresholds, not hidden by the viewer. No title is ever special-cased.
 * 2. Partition on EVERY pick: UNSEEN (not in persistent history AND not in the
 *    session/local seen set) vs SEEN/REPEAT. The unseen pool is always drained
 *    first; the seen pool is only used when no unseen games remain.
 * 3. New/unexplored games get freshness + cold-start boosts, plus a dedicated
 *    discovery slot every 3rd unseen pick.
 * 4. Scoring is transparent: quality/hold time (log/sqrt dampened), personal
 *    taste affinity, freshness, moderation penalty, anti-clump and controlled
 *    deterministic jitter.
 * 5. Seen fallback rotates by least-recently-seen + taste/quality + jitter, so
 *    repeating games never freezes on the same #1 card.
 *
 * The engine is pure and side-effect free (apart from `logFypDecision`, which
 * is dev-only). The same class runs in the browser and in /api/feed/select.
 */

import { inferTemplateSlug } from "./template";

export type FypCandidate = {
  id: string;
  title: string;
  description: string;
  hashtags: string[];
  thumbnail_url: string | null;
  template_slug: string | null;
  /** Game category (arcade, puzzle, runner, …); nullable for older games. */
  category?: string | null;
  creator_id: string;
  creator_username?: string | null;
  creator_avatar_url?: string | null;
  creator_country?: string | null;
  created_at: string;
  /** Optional server-side facts; used when present, ignored when absent. */
  status?: string;
  is_banned?: boolean;
  aspect_ratio?: string;
  game_code: string;
  ad_mode?: string;
  likes_count: number;
  saves_count: number;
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
  recent_opens?: number;
  recent_impressions?: number;
  recent_skips?: number;
  recent_completions?: number;
  country_impressions?: number;
  country_plays?: number;
  country_completions?: number;
  country_skips?: number;
  country_active_seconds?: number;
  country_likes?: number;
  country_saves?: number;
  report_count: number;
  spam_report_count: number;
  clickbait_report_count: number;
};

/** Compatible name used across the app. */
export type FeedCandidate = FypCandidate;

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
  tags?: string[];
  template?: string | null;
  creatorId?: string;
};

/** Everything the engine needs to know about the viewer. */
export type FypViewer = {
  userId?: string | null;
  country?: string | null;
  locale?: string | null;
  likedIds: ReadonlySet<string>;
  savedIds: ReadonlySet<string>;
  highPlay: HighPlayEntry[];
  interactions: ViewerInteraction[];
  sessionInteractions?: ViewerInteraction[];
  hiddenGameIds: ReadonlySet<string>;
  hiddenCreatorIds: ReadonlySet<string>;
};

export type FypPool = "unseen" | "seen";

export type FypReason =
  /** Fresh / discovery pick from the unseen pool. */
  | "unseen_fresh"
  /** Ranked (quality + taste) pick from the unseen pool. */
  | "unseen_ranked"
  /** Controlled catalog-mix slot: a proven older/seen game. */
  | "catalog_mix_older"
  /** All unseen games are exhausted; continuous seen-pool rotation. */
  | "seen_fallback"
  /** Legacy reasons kept for compatibility with pending server checkpoints. */
  | "unseen_top_scored"
  | "unseen_discovery_slot"
  | "unseen_taste_match"
  | "seen_fallback_cycle";

export type FypScoreParts = {
  quality: number;
  taste: number;
  freshness: number;
  coldStart: number;
  country: number;
  moderation: number;
  antiClump: number;
  jitter: number;
  seenRecency: number;
  total: number;
};

export type FypDecision = {
  gameId: string;
  pool: FypPool;
  reason: FypReason;
  /** Explicit telemetry label for this slot. */
  poolSource: "unseen_fresh" | "unseen_ranked" | "catalog_mix_older" | "seen_fallback";
  score: number;
  parts: FypScoreParts;
  step: number;
  /** How many candidates were skipped because they are still in cooldown. */
  cooldownSkippedCount: number;
};

export type FypState = {
  step: number;
  unseenPicks: number;
  mixPicks: number;
  servedIds: string[];
  servedCounts: Record<string, number>;
  recentTemplates: string[];
  recentCreators: string[];
  recentShownIds: string[];
  lastGameId: string | null;
};

export type FypDebug = {
  totalPublishedCount: number;
  eligibleCount: number;
  excludedCount: number;
  unseenCount: number;
  seenCount: number;
  step: number;
  unseenPicks: number;
  cooldownSkippedCount: number;
  mixEvery: number;
  lastPick: {
    gameId: string;
    title: string;
    pool: FypPool;
    reason: FypReason;
    poolSource: FypDecision["poolSource"];
    score: number;
    parts: FypScoreParts;
    cooldownSkippedCount: number;
  } | null;
  /** Top few alternatives with their scores, for verification. */
  alternatives: Array<{
    id: string;
    title: string;
    pool: FypPool;
    score: number;
  }>;
};

export type RankedGame = FypCandidate & {
  score: number;
  discovery: boolean;
  reason: FypReason;
  pool: FypPool;
};

export type ViewerSignals = FypViewer & {
  seenIds: ReadonlySet<string>;
  seenAt?: ReadonlyMap<string, number>;
  sessionSeenIds?: ReadonlySet<string>;
  refreshSeed?: string;
  now?: number;
};

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const INTERACTION_HALF_LIFE_DAYS = 14;
const MIN_INTERACTION_DECAY = 0.12;
const SESSION_INTERACTION_MULTIPLIER = 2.2;
const DEFAULT_DISCOVERY_EVERY = 3;
/** Every 4th slot goes to a proven older game when both pools are non-empty (25%). */
const DEFAULT_MIX_EVERY = 4;
/** Sliding cooldown window of recently shown cards in this session. */
const DEFAULT_RECENT_WINDOW = 8;
/** Hard ceiling on freshness + cold-start so new games cannot dominate forever. */
const MAX_LAUNCH_BOOST = 2.6;

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function log(value: number): number {
  return Math.log1p(Math.max(0, value));
}

function normalizeTag(tag: string): string {
  return tag.replace(/^#/, "").trim().toLowerCase();
}

/** Stable 32-bit hash (FNV-1a). */
function hash32(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  // Murmur3-style avalanche: without it, ids that differ only in the last
  // characters get almost identical jitter and the feed looks frozen.
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return hash >>> 0;
}

/** Deterministic jitter in [0, 1) keyed by seed + step + game id. */
function jitter(seed: string, step: number, id: string): number {
  return (hash32(`${seed}|${step}|${id}`) + 0.5) / 4294967296;
}

/**
 * Gumbel(0, 1) sample keyed by seed + step + id. Centred at zero, it gives a
 * Plackett-Luce style softmax order: near-tied unseen games rotate between
 * refreshes instead of freezing one title at #1, while large score gaps still
 * dominate.
 */
function gumbelJitter(seed: string, step: number, id: string): number {
  const u = clamp(jitter(seed, step, id), 1e-9, 1 - 1e-9);
  // Bounded so exploration never overrides a large cold-start advantage
  // (a legacy high-play game must not randomly win over unseen new games).
  return clamp(0.75 * (-Math.log(-Math.log(u)) - 0.5772156649), -0.85, 0.85);
}

function tagsOf(game: FypCandidate): string[] {
  const tags = (game.hashtags ?? []).map(normalizeTag).filter(Boolean);
  if (tags.length > 0) return tags;

  const inferred = game.template_slug
    ? templateFromSlug(game.template_slug)
    : game.game_code
      ? inferTemplateSlug(game.game_code)
      : null;

  return inferred ? [inferred] : [];
}

function templateFromSlug(value: string): string {
  return value.trim().toLowerCase();
}

function templateOf(game: FypCandidate): string | null {
  if (game.template_slug) return templateFromSlug(game.template_slug);
  if (typeof game.game_code === "string" && game.game_code) {
    return inferTemplateSlug(game.game_code);
  }
  return null;
}

function categoryOf(game: { category?: string | null }): string | null {
  const value = game.category;
  if (typeof value !== "string") return null;
  const cleaned = value.trim().toLowerCase();
  return cleaned || null;
}

function ageInDays(createdAt: string, now: number): number {
  const created = Date.parse(createdAt);
  if (!Number.isFinite(created)) return 0;
  return Math.max(0, (now - created) / DAY_MS);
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

/** Hard eligibility filters. Severe reports are excluded, not just penalised. */
export function isEligible(
  game: FypCandidate,
  hiddenGames: ReadonlySet<string>,
  hiddenCreators: ReadonlySet<string>,
): boolean {
  if (game.status && game.status !== "published") return false;
  if (game.is_banned) return false;
  if (game.aspect_ratio && game.aspect_ratio !== "9:16") return false;

  if (hiddenGames.has(game.id)) return false;
  if (game.creator_id && hiddenCreators.has(game.creator_id)) return false;

  if (game.clickbait_report_count >= 3) return false;
  if (game.spam_report_count >= 3) return false;
  if (game.report_count >= 6) return false;

  return true;
}

type TasteProfile = {
  tags: Map<string, number>;
  templates: Map<string, number>;
  categories: Map<string, number>;
  creators: Map<string, number>;
  tagIdf: Map<string, number>;
  strength: number;
};

type Baselines = {
  likeRate: number;
  saveRate: number;
  completionRate: number;
  skipRate: number;
  avgHoldSeconds: number;
};

function interactionWeight(kind: InteractionKind, value: number): number {
  switch (kind) {
    case "like":
      return 3.2;
    case "unlike":
      return -2.4;
    case "save":
      return 3.8;
    case "unsave":
      return -1.8;
    case "comment":
      return 4.0;
    case "share":
      return 4.6;
    case "complete":
      return 1.5;
    case "play":
      return Math.min(4, log(Math.max(0, value) / 30));
    case "open":
      return 1.5;
    case "impression":
      return value >= 4000 ? 0.45 : 0;
    case "skip":
      return -1.2;
    case "not_interested":
      return -7;
    case "hide_creator":
    case "report":
      return -6;
    default:
      return 0;
  }
}

/** Builds a decayed taste profile from every positive/negative signal we hold. */
function buildTasteProfile(
  games: FypCandidate[],
  viewer: FypViewer,
  now: number,
): TasteProfile {
  const tags = new Map<string, number>();
  const templates = new Map<string, number>();
  const categories = new Map<string, number>();
  const creators = new Map<string, number>();
  const tagIdf = new Map<string, number>();
  const byId = new Map(games.map((game) => [game.id, game]));

  let strength = 0;

  const documentFrequency = new Map<string, number>();
  for (const game of games) {
    for (const tag of new Set(tagsOf(game))) {
      documentFrequency.set(tag, (documentFrequency.get(tag) ?? 0) + 1);
    }
  }

  const maxIdf = Math.log(1 + Math.max(1, games.length));
  for (const [tag, frequency] of documentFrequency) {
    tagIdf.set(
      tag,
      Math.log(1 + games.length / (1 + frequency)) / Math.max(0.0001, maxIdf),
    );
  }

  type Meta = {
    tags: string[];
    template: string | null;
    category: string | null;
    creatorId: string;
  };
  const metaFor = (gameId: string): Meta | null => {
    const game = byId.get(gameId);
    if (game) {
      return {
        tags: tagsOf(game),
        template: templateOf(game),
        category: categoryOf(game),
        creatorId: game.creator_id,
      };
    }
    return null;
  };

  const add = (meta: Meta, weight: number) => {
    if (weight === 0) return;
    for (const tag of meta.tags) tags.set(tag, (tags.get(tag) ?? 0) + weight);
    if (meta.template) {
      templates.set(
        meta.template,
        (templates.get(meta.template) ?? 0) + weight,
      );
    }
    if (meta.category) {
      categories.set(
        meta.category,
        (categories.get(meta.category) ?? 0) + weight,
      );
    }
    if (meta.creatorId) {
      creators.set(
        meta.creatorId,
        (creators.get(meta.creatorId) ?? 0) + weight,
      );
    }
    if (weight > 0) strength += weight;
  };

  const addInteraction = (entry: ViewerInteraction, sessionBoost: number) => {
    const meta = metaFor(entry.gameId);
    if (!meta) return;

    const ageDays = Math.max(0, (now - entry.at) / DAY_MS);
    const decay = Math.max(
      MIN_INTERACTION_DECAY,
      Math.exp(-ageDays / INTERACTION_HALF_LIFE_DAYS),
    );
    add(meta, interactionWeight(entry.kind, entry.value ?? 0) * decay * sessionBoost);
  };

  for (const entry of viewer.interactions) addInteraction(entry, 1);
  for (const entry of viewer.sessionInteractions ?? []) {
    addInteraction(entry, SESSION_INTERACTION_MULTIPLIER);
  }

  const covered = new Set(
    [...viewer.interactions, ...(viewer.sessionInteractions ?? [])].map(
      (entry) => `${entry.kind}:${entry.gameId}`,
    ),
  );

  for (const id of viewer.likedIds) {
    if (covered.has(`like:${id}`)) continue;
    const meta = metaFor(id);
    if (meta) add(meta, 3.2 * 0.7);
  }

  for (const id of viewer.savedIds) {
    if (covered.has(`save:${id}`)) continue;
    const meta = metaFor(id);
    if (meta) add(meta, 3.8 * 0.7);
  }

  for (const entry of viewer.highPlay) {
    if (covered.has(`play:${entry.gameId}`)) continue;
    const meta = metaFor(entry.gameId) ?? {
      tags: entry.tags.map(normalizeTag).filter(Boolean),
      template: entry.template,
      category: null,
      creatorId: "",
    };
    const ageDays = Math.max(
      0,
      (now - (entry.lastPlayedAt ?? now)) / DAY_MS,
    );
    const decay = Math.max(
      MIN_INTERACTION_DECAY,
      Math.exp(-ageDays / INTERACTION_HALF_LIFE_DAYS),
    );
    add(meta, Math.min(2.4, 0.6 + entry.seconds / 240) * decay);
  }

  return { tags, templates, categories, creators, tagIdf, strength };
}

function computeBaselines(games: FypCandidate[]): Baselines {
  let impressions = 0;
  let plays = 0;
  let likes = 0;
  let saves = 0;
  let completions = 0;
  let skips = 0;
  let seconds = 0;

  for (const game of games) {
    const exposure = Math.max(game.impressions, game.opens, game.plays, 0);
    impressions += exposure;
    plays += Math.max(0, game.plays);
    likes += Math.max(0, game.likes_count);
    saves += Math.max(0, game.saves_count);
    completions += Math.max(0, game.completions);
    skips += Math.max(0, game.skips);
    seconds += Math.max(0, game.active_play_seconds);
  }

  return {
    likeRate: clamp(smooth(likes, Math.max(impressions, plays), 0.04, 30), 0.004, 0.5),
    saveRate: clamp(smooth(saves, Math.max(impressions, plays), 0.03, 30), 0.003, 0.4),
    completionRate: clamp(smooth(completions, plays, 0.35, 20), 0.05, 0.95),
    skipRate: clamp(smooth(skips, Math.max(impressions, plays), 0.2, 30), 0.02, 0.8),
    avgHoldSeconds: clamp(plays > 0 ? seconds / plays : 30, 5, 600),
  };
}

type ScoreContext = {
  viewer: FypViewer;
  profile: TasteProfile;
  baselines: Baselines;
  now: number;
  seed: string;
  step: number;
  recentTemplates: string[];
  recentCreators: string[];
  /** Oldest-served first, most-recent last. Drives seen-pool rotation. */
  servedOrder: string[];
  servedCounts: Map<string, number>;
  pool: FypPool;
};

/**
 * Quality / hold-time / engagement.
 *
 * Cumulative plays and seconds are SATURATING (1 - e^-x) rather than unbounded
 * logarithms: a legacy game with 9k plays must never permanently outrank every
 * newly published game. Per-play rates use fixed Bayesian priors so a brand-new
 * game with no data is not punished for lacking history.
 */
function qualityOf(game: FypCandidate, ctx: ScoreContext): number {
  const plays = Math.max(0, game.plays);
  const seconds = Math.max(0, game.active_play_seconds);
  const priorPlays = 10;
  const priorHoldSeconds = 20;

  const avgHoldSeconds =
    (seconds + priorHoldSeconds * priorPlays) / (plays + priorPlays);
  const replayRate =
    (Math.max(0, game.replays) + 0.2 * priorPlays) / (plays + priorPlays);
  const exposure = Math.max(game.impressions, game.opens, plays, 0);

  // Fixed priors (not global averages dominated by one viral game).
  const likeRate = smooth(game.likes_count, exposure, 0.05, 25);
  const saveRate = smooth(game.saves_count, exposure, 0.03, 25);
  const completionRate = smooth(game.completions, plays, 0.35, 15);
  const skipRate = smooth(
    game.skips,
    Math.max(game.impressions, 1),
    0.2,
    25,
  );

  const sticky =
    0.9 * log(avgHoldSeconds / 30) +
    1.0 * (1 - Math.exp(-seconds / 3000)) +
    0.5 * (1 - Math.exp(-plays / 150)) +
    0.7 * (replayRate - 0.2);

  const engagement =
    1.0 * (log(likeRate * 100) - log(5)) +
    0.8 * (log(saveRate * 100) - log(3)) +
    0.5 * (log(completionRate * 10) - log(3.5)) -
    1.0 * (skipRate - 0.2) * 3;

  // Keep ctx referenced for the country/taste context without letting global
  // baselines re-introduce a legacy-game bias.
  void ctx;
  return clamp(sticky + engagement, -2.5, 4);
}

/** Taste match against templates, hashtags and creators the user engaged with. */
function tasteOf(game: FypCandidate, ctx: ScoreContext): number {
  let bonus = 0;

  for (const tag of new Set(tagsOf(game))) {
    const affinity = ctx.profile.tags.get(tag) ?? 0;
    if (affinity === 0) continue;
    const rarity = 0.55 + 0.45 * (ctx.profile.tagIdf.get(tag) ?? 0.5);
    bonus +=
      Math.sign(affinity) * Math.min(2.4, log(Math.abs(affinity))) * rarity * 0.55;
  }

  const template = templateOf(game);
  if (template) {
    const affinity = ctx.profile.templates.get(template) ?? 0;
    if (affinity !== 0) {
      bonus += Math.sign(affinity) * Math.min(2.6, log(Math.abs(affinity))) * 0.8;
    }
  }

  const category = categoryOf(game);
  if (category) {
    const affinity = ctx.profile.categories.get(category) ?? 0;
    if (affinity !== 0) {
      bonus += Math.sign(affinity) * Math.min(2.4, log(Math.abs(affinity))) * 0.9;
    }
  }

  const creatorAffinity = ctx.profile.creators.get(game.creator_id) ?? 0;
  if (creatorAffinity !== 0) {
    bonus +=
      Math.sign(creatorAffinity) *
      Math.min(2.2, log(Math.abs(creatorAffinity))) *
      0.85;
  }

  return clamp(bonus, -5, 5);
}

function freshnessOf(game: FypCandidate, now: number): number {
  return Math.exp(-ageInDays(game.created_at, now) / 14);
}

/** New and low-impression games actively compete with legacy high-play games. */
function coldStartOf(game: FypCandidate, now: number): number {
  const age = ageInDays(game.created_at, now);
  const plays = Math.max(0, game.plays);
  const impressions = Math.max(0, game.impressions);

  let boost = 0;
  if (age <= 7) boost += 1.3;
  else if (age <= 30) boost += 0.5;

  if (plays < 10) boost += 1.1;
  else if (plays < 50) boost += 0.55;
  else if (plays < 150) boost += 0.2;

  if (impressions < 25) boost += 0.7;
  else if (impressions < 100) boost += 0.3;

  return boost;
}

function countryOf(game: FypCandidate, ctx: ScoreContext): number {
  const country = (ctx.viewer.country ?? "").toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) return 0;

  const exposure = Math.max(
    game.country_impressions ?? 0,
    game.country_plays ?? 0,
  );

  let boost = 0;
  if (exposure >= 3) {
    const playRate = smooth(
      game.country_plays ?? 0,
      exposure,
      clamp((game.plays + 1) / (Math.max(1, game.impressions) + 20), 0.05, 0.9),
      8,
    );
    const likeRate = smooth(
      game.country_likes ?? 0,
      Math.max(game.country_plays ?? 0, 1),
      ctx.baselines.likeRate,
      8,
    );
    boost +=
      1.0 * (log(playRate * 10) - log(0.25 * 10)) +
      0.7 * (log(likeRate * 100) - log(ctx.baselines.likeRate * 100));
    boost = clamp(boost, -1, 1.5);
  }

  if (
    game.creator_country &&
    game.creator_country.toUpperCase() === country
  ) {
    boost += 0.25;
  }

  return boost;
}

function moderationOf(game: FypCandidate): number {
  const bad =
    game.spam_report_count + game.clickbait_report_count;
  const other = Math.max(0, game.report_count - bad);
  return -(0.4 * bad + 0.08 * other);
}

/** Avoid serving the same template/creator several cards in a row. */
function antiClumpOf(game: FypCandidate, ctx: ScoreContext): number {
  const template = templateOf(game);
  let penalty = 0;

  if (template) {
    let streak = 0;
    for (const recent of ctx.recentTemplates) {
      if (recent !== template) break;
      streak += 1;
    }
    if (streak >= 2) penalty -= 0.6;
    else if (streak === 1) penalty -= 0.2;
  }

  if (game.creator_id) {
    let creatorStreak = 0;
    for (const recent of ctx.recentCreators) {
      if (recent !== game.creator_id) break;
      creatorStreak += 1;
    }
    if (creatorStreak >= 2) penalty -= 1.0;
    else if (creatorStreak === 1) penalty -= 0.3;
  }

  return penalty;
}

function partsFrom(values: Omit<FypScoreParts, "total">): FypScoreParts {
  return {
    ...values,
    total:
      values.quality +
      values.taste +
      values.freshness +
      values.coldStart +
      values.country +
      values.moderation +
      values.antiClump +
      values.jitter +
      values.seenRecency,
  };
}

/** Dampened launch boost: freshness + cold-start cannot grow without bound. */
function capLaunchBoost(parts: FypScoreParts, max = MAX_LAUNCH_BOOST): FypScoreParts {
  const sum = parts.freshness + parts.coldStart;
  if (sum <= max || sum <= 0) return parts;

  return partsFrom({
    quality: parts.quality,
    taste: parts.taste,
    freshness: (parts.freshness / sum) * max,
    coldStart: (parts.coldStart / sum) * max,
    country: parts.country,
    moderation: parts.moderation,
    antiClump: parts.antiClump,
    jitter: parts.jitter,
    seenRecency: parts.seenRecency,
  });
}

function scoreUnseen(game: FypCandidate, ctx: ScoreContext): FypScoreParts {
  const quality = qualityOf(game, ctx);
  const taste = tasteOf(game, ctx);
  const freshness = freshnessOf(game, ctx.now);
  const coldStart = coldStartOf(game, ctx.now);
  const country = countryOf(game, ctx);
  const moderation = moderationOf(game);
  const antiClump = antiClumpOf(game, ctx);
  const jitterValue = gumbelJitter(ctx.seed, ctx.step, game.id);

  return capLaunchBoost(
    partsFrom({
      quality: ctx.profile.strength > 0.5 ? quality * 0.75 : quality,
      taste: taste * (ctx.profile.strength > 0.5 ? 1.25 : 0.35),
      freshness: freshness * 1.1,
      coldStart,
      country,
      moderation,
      antiClump,
      jitter: jitterValue,
      seenRecency: 0,
    }),
  );
}

function scoreDiscovery(game: FypCandidate, ctx: ScoreContext): FypScoreParts {
  const parts = scoreUnseen(game, ctx);
  const age = ageInDays(game.created_at, ctx.now);

  // Discovery slots are explicitly for fresh creators / low-exposure games.
  parts.freshness += age <= 14 ? 1.6 : age <= 45 ? 0.4 : -1.2;
  parts.coldStart +=
    game.impressions < 40 ? 1.1 : game.impressions < 150 ? 0.4 : -0.8;
  parts.quality *= 0.45;
  parts.taste *= 0.5;

  return capLaunchBoost(
    partsFrom({
      quality: parts.quality,
      taste: parts.taste,
      freshness: parts.freshness,
      coldStart: parts.coldStart,
      country: parts.country,
      moderation: parts.moderation,
      antiClump: parts.antiClump,
      jitter: parts.jitter,
      seenRecency: 0,
    }),
    MAX_LAUNCH_BOOST + 0.4,
  );
}

/** Catalog-mix slot: reward proven hold time / replays / taste, never cold-start. */
function scoreCatalogMix(game: FypCandidate, ctx: ScoreContext): FypScoreParts {
  const seen = scoreSeen(game, ctx, undefined);
  return partsFrom({
    quality: seen.quality + qualityOf(game, ctx) * 0.5,
    taste: seen.taste,
    freshness: seen.freshness * 0.5,
    coldStart: 0,
    country: seen.country,
    moderation: seen.moderation,
    antiClump: seen.antiClump,
    jitter: seen.jitter,
    seenRecency: seen.seenRecency,
  });
}

function scoreSeen(
  game: FypCandidate,
  ctx: ScoreContext,
  seenAt: number | undefined,
): FypScoreParts {
  // Session recency dominates: the game served longest ago goes first. Wall
  // clock recency is a secondary tie-breaker for history from earlier visits.
  const orderIndex = ctx.servedOrder.indexOf(game.id);
  // Least-recently-served gets a *nudge*, not a rigid slot. Together with
  // taste/quality and seeded Gumbel noise this avoids a mechanical
  // A -> B -> A -> B loop whenever more than two games are available.
  const orderScore =
    orderIndex < 0
      ? 1.2
      : clamp(
          (1.8 * (ctx.servedOrder.length - 1 - orderIndex)) /
            Math.max(1, ctx.servedOrder.length - 1),
          0,
          1.8,
        );
  const clockRecency = seenAt
    ? clamp(Math.log1p(Math.max(0, (Date.now() - seenAt) / HOUR_MS) / 2), 0, 1.2)
    : 1.2;
  const timesShown = ctx.servedCounts.get(game.id) ?? 0;
  const frequencyPenalty = 2.2 * log(1 + timesShown);
  const seenRecency = orderScore + clockRecency * 0.35 - frequencyPenalty;
  const quality = qualityOf(game, ctx);
  const taste = tasteOf(game, ctx);

  return partsFrom({
    quality: quality * 0.55,
    taste: taste * 1.05,
    freshness: freshnessOf(game, ctx.now) * 0.2,
    // Cold-start already did its job in the unseen pool; it must not keep the
    // same few new games on top forever once everything has been seen.
    coldStart: 0,
    country: countryOf(game, ctx) * 0.3,
    moderation: moderationOf(game),
    antiClump: antiClumpOf(game, ctx),
    jitter: 0.55 * (gumbelJitter(`${ctx.seed}|seen`, ctx.step, game.id) / 0.85),
    seenRecency,
  });
}

function poolSourceFor(
  reason: FypReason,
): FypDecision["poolSource"] {
  switch (reason) {
    case "unseen_discovery_slot":
    case "unseen_fresh":
      return "unseen_fresh";
    case "unseen_top_scored":
    case "unseen_taste_match":
    case "unseen_ranked":
      return "unseen_ranked";
    case "catalog_mix_older":
      return "catalog_mix_older";
    case "seen_fallback_cycle":
    case "seen_fallback":
    default:
      return "seen_fallback";
  }
}

export type FypSelectorOptions = {
  candidates: FypCandidate[];
  viewer: FypViewer;
  /** Persistent history (feed_history / localStorage) with timestamps. */
  seenAt?: ReadonlyMap<string, number>;
  /** Games already shown in this browser session. */
  sessionSeenIds?: ReadonlySet<string>;
  seed?: string;
  now?: number;
  discoveryEvery?: number;
  /** One in this many slots is reserved for older/seen games (default 4). */
  mixEvery?: number;
  /** Sliding cooldown window size (default 8). */
  recentWindow?: number;
  initialState?: Partial<FypState>;
};

/**
 * Stateful selector. Call `next()` once per served slot and `markSeen()` when
 * a card is actually displayed. All decisions are deterministic for a given
 * seed + state, with controlled jitter instead of a frozen #1 game.
 */
export class FypSelector {
  private readonly candidateById: Map<string, FypCandidate>;
  private readonly eligible: FypCandidate[];
  private readonly viewer: FypViewer;
  private readonly seenAtMap: Map<string, number>;
  private readonly sessionSeen: Set<string>;
  private readonly served: Set<string>;
  private servedOrder: string[];
  private readonly servedCounts: Map<string, number>;
  private readonly hiddenGames: Set<string>;
  private readonly hiddenCreators: Set<string>;
  private readonly profile: TasteProfile;
  private readonly baselines: Baselines;
  private readonly seed: string;
  private readonly discoveryEvery: number;
  private readonly mixEvery: number;
  private readonly recentWindow: number;
  private readonly now: number;

  private step: number;
  private unseenPicks: number;
  private mixPicks: number;
  private recentTemplates: string[];
  private recentCreators: string[];
  private recentShownIds: string[];
  private lastGameId: string | null;
  private lastDecision: FypDecision | null = null;
  private lastCooldownSkipped = 0;

  constructor(options: FypSelectorOptions) {
    this.candidateById = new Map(
      options.candidates.map((game) => [game.id, game]),
    );
    this.viewer = options.viewer;
    this.seed = options.seed ?? "default";
    this.now = options.now ?? Date.now();
    this.discoveryEvery = Math.max(1, options.discoveryEvery ?? DEFAULT_DISCOVERY_EVERY);
    this.mixEvery = Math.max(2, options.mixEvery ?? DEFAULT_MIX_EVERY);
    this.recentWindow = Math.max(1, options.recentWindow ?? DEFAULT_RECENT_WINDOW);
    this.seenAtMap = new Map(options.seenAt ?? []);
    this.sessionSeen = new Set(options.sessionSeenIds ?? []);
    this.served = new Set(options.initialState?.servedIds ?? []);
    this.servedOrder = [...(options.initialState?.servedIds ?? [])];
    this.servedCounts = new Map(
      Object.entries(options.initialState?.servedCounts ?? {}).map(([id, count]) => [
        id,
        Math.max(0, Number(count) || 0),
      ]),
    );
    this.hiddenGames = new Set(options.viewer.hiddenGameIds);
    this.hiddenCreators = new Set(options.viewer.hiddenCreatorIds);
    this.step = options.initialState?.step ?? 0;
    this.unseenPicks = options.initialState?.unseenPicks ?? 0;
    this.mixPicks = options.initialState?.mixPicks ?? 0;
    this.recentTemplates = [...(options.initialState?.recentTemplates ?? [])];
    this.recentCreators = [...(options.initialState?.recentCreators ?? [])];
    this.recentShownIds = [...(options.initialState?.recentShownIds ?? [])];
    this.lastGameId = options.initialState?.lastGameId ?? null;

    this.eligible = options.candidates.filter((game) =>
      isEligible(game, this.hiddenGames, this.hiddenCreators),
    );
    this.profile = buildTasteProfile(this.eligible, this.viewer, this.now);
    this.baselines = computeBaselines(this.eligible);
  }

  /** Games with no persistent history AND no current-session view. */
  private unseenPool(): FypCandidate[] {
    return this.eligible.filter(
      (game) =>
        !this.seenAtMap.has(game.id) &&
        !this.sessionSeen.has(game.id) &&
        !this.served.has(game.id),
    );
  }

  private seenPool(): FypCandidate[] {
    return this.eligible.filter(
      (game) =>
        this.seenAtMap.has(game.id) ||
        this.sessionSeen.has(game.id) ||
        this.served.has(game.id),
    );
  }

  /**
   * Anti-repeat + anti-clump filters applied BEFORE scoring so the score stays
   * transparent: no immediate replay, and never a 3rd identical template in a
   * row when a different-template game is available.
   */
  private pickable(base: FypCandidate[]): FypCandidate[] {
    const withoutRepeat =
      base.length > 1
        ? base.filter((game) => game.id !== this.lastGameId)
        : base;

    // Recently shown games are skipped when any alternative exists.
    const cooling = withoutRepeat.filter((game) =>
      this.recentShownIds.includes(game.id),
    );
    this.lastCooldownSkipped = cooling.length;
    const allowed =
      cooling.length > 0 && cooling.length < withoutRepeat.length
        ? withoutRepeat.filter((game) => !this.recentShownIds.includes(game.id))
        : withoutRepeat;

    const [last, previous] = this.recentTemplates;
    if (last && previous && last === previous) {
      const clumped = allowed.filter((game) => templateOf(game) === last);
      if (clumped.length > 0 && clumped.length < allowed.length) {
        return allowed.filter((game) => !clumped.includes(game));
      }
    }

    return allowed;
  }

  private rememberShown(id: string): void {
    this.recentShownIds = [
      id,
      ...this.recentShownIds.filter((shown) => shown !== id),
    ].slice(0, this.recentWindow);
  }

  /** True when this slot is reserved for a proven older/catalog game. */
  private catalogMixSlot(unseenCount: number, seenCount: number): boolean {
    if (seenCount === 0) return false;
    if (this.lastDecision?.poolSource === "catalog_mix_older") return false;

    const unseenDue =
      this.unseenPicks > 0 && (this.unseenPicks + 1) % this.mixEvery === 0;

    if (unseenCount > 0) {
      return (this.step + 1) % this.mixEvery === 0;
    }

    // After the unseen pool drains, allow exactly one final catalog-mix slot
    // so a small fresh batch still yields to proven older games once.
    return unseenDue && this.mixPicks === 0;
  }

  private context(pool: FypPool): ScoreContext {
    return {
      viewer: this.viewer,
      profile: this.profile,
      baselines: this.baselines,
      now: this.now,
      seed: this.seed,
      step: this.step,
      recentTemplates: this.recentTemplates,
      recentCreators: this.recentCreators,
      servedOrder: this.servedOrder,
      servedCounts: this.servedCounts,
      pool,
    };
  }

  /**
   * Pick the next card. Unseen games are heavily favoured, but while both
   * pools exist every 4th slot is reserved for a high-value older game so a
   * fresh batch cannot hide the rest of the catalog. `force` honours a
   * server-side decision while keeping local state in sync.
   */
  next(
    force?: { gameId: string; reason: FypReason; score?: number; parts?: FypScoreParts },
  ): FypDecision | null {
    if (this.eligible.length === 0) return null;

    const unseen = this.unseenPool();
    const seen = this.seenPool();
    const isCatalogMixSlot = this.catalogMixSlot(unseen.length, seen.length);
    const pool: FypPool =
      isCatalogMixSlot || unseen.length === 0 ? "seen" : "unseen";
    let base = pool === "unseen" ? unseen : seen;

    // Coverage guard: once any game has been served in this selector session,
    // finish the rest of the eligible catalog before allowing a repeat. This
    // prevents two high-scoring titles from monopolising a small catalog.
    if (pool === "seen" && this.served.size > 0) {
      const notYetServed = base.filter((game) => !this.served.has(game.id));
      if (notYetServed.length > 0) base = notYetServed;
    }

    const candidates = this.pickable(base);

    if (candidates.length === 0) return null;

    const ctx = this.context(pool);
    let chosen: FypCandidate;
    let reason: FypReason;
    let parts: FypScoreParts;

    if (force && candidates.some((game) => game.id === force.gameId)) {
      chosen = candidates.find((game) => game.id === force.gameId) as FypCandidate;
      reason = force.reason;
      parts =
        force.parts ??
        (pool === "unseen"
          ? scoreUnseen(chosen, ctx)
          : isCatalogMixSlot
            ? scoreCatalogMix(chosen, ctx)
            : scoreSeen(chosen, ctx, this.seenAtMap.get(chosen.id)));
    } else if (pool === "unseen") {
      const isDiscoverySlot =
        (this.unseenPicks + 1) % this.discoveryEvery === 0;

      if (isDiscoverySlot) {
        const discoveryCandidates = candidates.filter((game) => {
          const age = ageInDays(game.created_at, this.now);
          return age <= 14 || game.plays < 50 || game.impressions < 100;
        });

        if (discoveryCandidates.length > 0) {
          const scored = discoveryCandidates.map((game) => ({
            game,
            parts: scoreDiscovery(game, ctx),
          }));
          scored.sort((a, b) => b.parts.total - a.parts.total);
          chosen = scored[0].game;
          parts = scored[0].parts;
          reason = "unseen_fresh";
        } else {
          const scored = candidates.map((game) => ({
            game,
            parts: scoreUnseen(game, ctx),
          }));
          scored.sort((a, b) => b.parts.total - a.parts.total);
          chosen = scored[0].game;
          parts = scored[0].parts;
          reason = "unseen_ranked";
        }
      } else {
        const scored = candidates.map((game) => ({
          game,
          parts: scoreUnseen(game, ctx),
        }));
        scored.sort((a, b) => b.parts.total - a.parts.total);
        chosen = scored[0].game;
        parts = scored[0].parts;
        reason = "unseen_ranked";
      }
    } else if (isCatalogMixSlot) {
      const scored = candidates.map((game) => ({
        game,
        parts: scoreCatalogMix(game, ctx),
      }));
      scored.sort((a, b) => b.parts.total - a.parts.total);
      chosen = scored[0].game;
      parts = scored[0].parts;
      reason = "catalog_mix_older";
    } else {
      const scored = candidates.map((game) => ({
        game,
        parts: scoreSeen(game, ctx, this.seenAtMap.get(game.id)),
      }));
      scored.sort((a, b) => b.parts.total - a.parts.total);
      chosen = scored[0].game;
      parts = scored[0].parts;
      reason = "seen_fallback";
    }

    this.served.add(chosen.id);
    this.servedCounts.set(chosen.id, (this.servedCounts.get(chosen.id) ?? 0) + 1);
    this.servedOrder = [
      ...this.servedOrder.filter((id) => id !== chosen.id),
      chosen.id,
    ];
    this.rememberShown(chosen.id);
    this.lastGameId = chosen.id;
    this.step += 1;
    if (pool === "unseen") this.unseenPicks += 1;
    if (isCatalogMixSlot) this.mixPicks += 1;

    const template = templateOf(chosen);
    if (template) {
      this.recentTemplates = [template, ...this.recentTemplates].slice(0, 4);
    }
    if (chosen.creator_id) {
      this.recentCreators = [chosen.creator_id, ...this.recentCreators].slice(0, 4);
    }

    this.lastDecision = {
      gameId: chosen.id,
      pool,
      reason,
      poolSource: poolSourceFor(reason),
      score: parts.total,
      parts,
      step: this.step,
      cooldownSkippedCount: this.lastCooldownSkipped,
    };

    return this.lastDecision;
  }

  /** Called when a card is actually displayed (impression / view). */
  markSeen(gameId: string, at = Date.now()): void {
    this.sessionSeen.add(gameId);
    const previous = this.seenAtMap.get(gameId) ?? 0;
    if (at > previous) this.seenAtMap.set(gameId, at);

    this.served.add(gameId);
    this.servedOrder = [
      ...this.servedOrder.filter((id) => id !== gameId),
      gameId,
    ];
    this.rememberShown(gameId);
  }

  /** Remove a game from all future picks ("Not interested", report, etc.). */
  remove(gameId: string): void {
    this.hiddenGames.add(gameId);
    const index = this.eligible.findIndex((game) => game.id === gameId);
    if (index >= 0) this.eligible.splice(index, 1);
    this.candidateById.delete(gameId);
  }

  removeCreator(creatorId: string): void {
    this.hiddenCreators.add(creatorId);
    for (let index = this.eligible.length - 1; index >= 0; index -= 1) {
      if (this.eligible[index].creator_id === creatorId) {
        this.eligible.splice(index, 1);
      }
    }
  }

  updateGame(game: FypCandidate): void {
    this.candidateById.set(game.id, game);
    const index = this.eligible.findIndex((item) => item.id === game.id);
    if (index >= 0) this.eligible[index] = game;
  }

  hasGame(gameId: string): boolean {
    return this.candidateById.has(gameId);
  }

  state(): FypState {
    return {
      step: this.step,
      unseenPicks: this.unseenPicks,
      mixPicks: this.mixPicks,
      servedIds: [...this.servedOrder],
      servedCounts: Object.fromEntries(this.servedCounts),
      recentTemplates: [...this.recentTemplates],
      recentCreators: [...this.recentCreators],
      recentShownIds: [...this.recentShownIds],
      lastGameId: this.lastGameId,
    };
  }

  debug(): FypDebug {
    const unseen = this.unseenPool();
    const seen = this.seenPool();
    const isCatalogMixSlot = this.catalogMixSlot(unseen.length, seen.length);
    const pool: FypPool = isCatalogMixSlot || unseen.length === 0 ? "seen" : "unseen";
    const base = pool === "unseen" ? unseen : seen;
    const pickable = this.pickable(base);
    const ctx = this.context(pool);
    const alternatives = pickable
      .map((game) => ({
        id: game.id,
        title: game.title,
        pool,
        score: (pool === "unseen"
          ? scoreUnseen(game, ctx)
          : isCatalogMixSlot
            ? scoreCatalogMix(game, ctx)
            : scoreSeen(game, ctx, this.seenAtMap.get(game.id))
        ).total,
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 4);

    return {
      totalPublishedCount: this.candidateById.size,
      eligibleCount: this.eligible.length,
      excludedCount: this.candidateById.size - this.eligible.length,
      unseenCount: unseen.length,
      seenCount: seen.length,
      step: this.step,
      unseenPicks: this.unseenPicks,
      cooldownSkippedCount: this.lastCooldownSkipped,
      mixEvery: this.mixEvery,
      lastPick: this.lastDecision
        ? {
            gameId: this.lastDecision.gameId,
            title:
              this.candidateById.get(this.lastDecision.gameId)?.title ??
              this.lastDecision.gameId,
            pool: this.lastDecision.pool,
            reason: this.lastDecision.reason,
            poolSource: this.lastDecision.poolSource,
            score: this.lastDecision.score,
            parts: this.lastDecision.parts,
            cooldownSkippedCount: this.lastDecision.cooldownSkippedCount,
          }
        : null,
      alternatives,
    };
  }
}

/** Full ordered list for the Search page (still unseen-first, then repeats). */
export function rankAll(options: FypSelectorOptions): RankedGame[] {
  const selector = new FypSelector(options);
  const result: RankedGame[] = [];
  const used = new Set<string>();
  const maxSteps = Math.max(1, options.candidates.length * 3);

  // The feed itself is unending, but list consumers (Search, fallbacks) need a
  // finite unique ordering, so skip repeats once every game has been covered.
  for (let index = 0; index < maxSteps && used.size < options.candidates.length; index += 1) {
    const decision = selector.next();
    if (!decision) break;

    const game = options.candidates.find((item) => item.id === decision.gameId);
    if (!game) break;

    if (used.has(game.id)) continue;
    used.add(game.id);

    result.push({
      ...game,
      score: decision.score,
      discovery:
        decision.reason === "unseen_discovery_slot" ||
        decision.reason === "unseen_fresh",
      reason: decision.reason,
      pool: decision.pool,
    });
  }

  return result;
}

export function formatFypDebug(debug: FypDebug): string {
  const pick = debug.lastPick;
  return [
    `FYP step ${debug.step} · unseen picks ${debug.unseenPicks}`,
    `published ${debug.totalPublishedCount} · eligible ${debug.eligibleCount} · excluded ${debug.excludedCount}`,
    `unseen ${debug.unseenCount} · seen ${debug.seenCount} · mix 1/${debug.mixEvery} · cooldownSkipped ${debug.cooldownSkippedCount}`,
    pick
      ? `picked ${pick.title} [${pick.poolSource}] score ${pick.score.toFixed(2)}`
      : "no pick yet",
  ].join("\n");
}

/** Dev-only decision log; safe to call on every pick. */
export function logFypDecision(decision: FypDecision, debug: FypDebug): void {
  if (typeof window === "undefined") return;

  const debugQuery = new URLSearchParams(window.location.search).has("fypDebug");
  if (process.env.NODE_ENV !== "development" && !debugQuery) return;

  console.debug("[FYP]", {
    step: decision.step,
    gameId: decision.gameId,
    pool: decision.pool,
    reason: decision.reason,
    poolSource: decision.poolSource,
    score: decision.score.toFixed(3),
    parts: decision.parts,
    totalPublishedCount: debug.totalPublishedCount,
    unseenCount: debug.unseenCount,
    seenCount: debug.seenCount,
    cooldownSkippedCount: decision.cooldownSkippedCount,
    mixEvery: debug.mixEvery,
    alternatives: debug.alternatives,
  });
}
