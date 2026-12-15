/**
 * Personalized Discovery Feed ranking.
 *
 * Pure, dependency-light scoring: no ML model, no network calls. Stronger
 * weight is given to active hold time and replays than to raw plays so games
 * people actually stay in outrank instant-swipe games. Signed-in viewers get a
 * light interest boost from their likes, saves and high-play-time games;
 * logged-out/new viewers get a freshness/quality blend instead.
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
  plays: number;
  active_play_seconds: number;
  replays: number;
  report_count: number;
  spam_report_count: number;
  clickbait_report_count: number;
};

export type HighPlayEntry = {
  gameId: string;
  tags: string[];
  template: string | null;
  seconds: number;
};

export type ViewerSignals = {
  userId: string | null;
  likedIds: ReadonlySet<string>;
  savedIds: ReadonlySet<string>;
  highPlay: HighPlayEntry[];
  seenIds: ReadonlySet<string>;
};

export type RankedGame = FeedCandidate & {
  score: number;
  discovery: boolean;
};

const DAY_MS = 24 * 60 * 60 * 1000;
const LOG_MINUTE = 30; // ~30 seconds of active play is one "unit" of hold time

function log(value: number): number {
  return Math.log1p(Math.max(0, value));
}

function normalizeTag(tag: string): string {
  return tag.replace(/^#/, "").trim().toLowerCase();
}

function tagsOf(game: FeedCandidate): Set<string> {
  return new Set(game.hashtags.map(normalizeTag).filter(Boolean));
}

function templateOf(game: FeedCandidate): string | null {
  return game.template_slug ?? inferTemplateSlug(game.game_code);
}

function ageInDays(game: FeedCandidate, now: number): number {
  const created = Date.parse(game.created_at);
  if (!Number.isFinite(created)) return 0;
  return Math.max(0, (now - created) / DAY_MS);
}

function freshnessOf(game: FeedCandidate, now: number): number {
  return Math.exp(-ageInDays(game, now) / 12);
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

function stableHash(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) {
    hash = (hash * 31 + value.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}

function buildInterests(
  candidates: FeedCandidate[],
  viewer: ViewerSignals,
): { tags: Map<string, number>; templates: Map<string, number> } {
  const tags = new Map<string, number>();
  const templates = new Map<string, number>();
  const byId = new Map(candidates.map((game) => [game.id, game]));

  function add(game: FeedCandidate | undefined, weight: number) {
    if (!game) return;

    const template = templateOf(game);
    if (template) {
      templates.set(template, (templates.get(template) ?? 0) + weight);
    }

    for (const tag of tagsOf(game)) {
      tags.set(tag, (tags.get(tag) ?? 0) + weight);
    }
  }

  for (const id of viewer.likedIds) add(byId.get(id), 1);
  for (const id of viewer.savedIds) add(byId.get(id), 1.2);

  for (const entry of viewer.highPlay) {
    const weight = Math.min(2, 0.5 + entry.seconds / 240);
    add(byId.get(entry.gameId), weight);

    const template = entry.template ?? null;
    if (template) {
      templates.set(template, (templates.get(template) ?? 0) + weight);
    }
    for (const tag of entry.tags.map(normalizeTag).filter(Boolean)) {
      tags.set(tag, (tags.get(tag) ?? 0) + weight);
    }
  }

  return { tags, templates };
}

function scoreGame(
  game: FeedCandidate,
  viewer: ViewerSignals,
  interests: ReturnType<typeof buildInterests>,
  hasHistory: boolean,
  now: number,
): number {
  const plays = Math.max(0, game.plays);
  const seconds = Math.max(0, game.active_play_seconds);
  const replays = Math.max(0, game.replays);
  const averageHold = seconds / Math.max(1, plays);

  // Hold time and replays deliberately outweigh raw plays and raw likes.
  let score =
    1.1 * log(plays) +
    2.8 * log(seconds / LOG_MINUTE) +
    2.2 * log(replays) +
    1.4 * log(averageHold / LOG_MINUTE) +
    0.8 * log(game.likes_count) +
    0.9 * log(game.saves_count);

  // Logged-out and brand-new viewers get a stronger freshness component.
  score += (hasHistory ? 0.5 : 1.6) * freshnessOf(game, now);

  score *= reportMultiplier(game);

  if (hasHistory) {
    const template = templateOf(game);
    let boost = 0;

    if (template && interests.templates.has(template)) {
      boost += 1.4 * Math.min(2, interests.templates.get(template) ?? 0);
    }

    for (const tag of tagsOf(game)) {
      boost += 0.5 * Math.min(2, interests.tags.get(tag) ?? 0);
    }

    score += Math.min(boost, 3.2);
  }

  // Already-seen games stay available but sink to the bottom on the next load.
  if (viewer.seenIds.has(game.id)) score -= 12;

  return score;
}

function isDiscoveryCandidate(
  game: FeedCandidate,
  seenIds: ReadonlySet<string>,
  now: number,
): boolean {
  if (seenIds.has(game.id) || !isReportSafe(game)) return false;
  return game.plays < 30 || ageInDays(game, now) <= 7;
}

function discoveryScore(game: FeedCandidate, now: number): number {
  return (
    2.5 * freshnessOf(game, now) +
    0.6 * log(game.likes_count + game.saves_count) -
    0.3 * log(game.plays) +
    (stableHash(game.id) % 1000) / 100000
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
    now = Date.now(),
    discoveryEvery = 6,
  } = options;

  const hasHistory =
    viewer.likedIds.size > 0 ||
    viewer.savedIds.size > 0 ||
    viewer.highPlay.length > 0;
  const interests = buildInterests(candidates, viewer);

  const scored: RankedGame[] = candidates
    .filter(isReportSafe)
    .map((game) => ({
      ...game,
      score: scoreGame(game, viewer, interests, hasHistory, now),
      discovery: false,
    }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        stableHash(b.id) - stableHash(a.id) ||
        Date.parse(b.created_at) - Date.parse(a.created_at),
    );

  if (discoveryEvery <= 0) return scored;

  const discoveryPool = scored
    .filter((game) => isDiscoveryCandidate(game, viewer.seenIds, now))
    .sort(
      (a, b) =>
        discoveryScore(b, now) - discoveryScore(a, now) ||
        stableHash(b.id) - stableHash(a.id),
    );

  const result: RankedGame[] = [];
  const used = new Set<string>();
  let discoveryIndex = 0;

  for (let index = 0; index < scored.length; index += 1) {
    let pick = scored[index];

    if (
      index > 0 &&
      (index + 1) % discoveryEvery === 0 &&
      discoveryIndex < discoveryPool.length
    ) {
      while (
        discoveryIndex < discoveryPool.length &&
        used.has(discoveryPool[discoveryIndex].id)
      ) {
        discoveryIndex += 1;
      }

      const candidate = discoveryPool[discoveryIndex];
      if (candidate && !used.has(candidate.id)) {
        pick = { ...candidate, discovery: true };
        discoveryIndex += 1;
      }
    }

    if (used.has(pick.id)) continue;
    used.add(pick.id);
    result.push(pick);
  }

  // A discovery pick can be a game that also appears later in the ranked list.
  // Put the displaced games at the end instead of dropping them from the feed.
  for (const game of scored) {
    if (used.has(game.id)) continue;
    used.add(game.id);
    result.push(game);
  }

  return result;
}
