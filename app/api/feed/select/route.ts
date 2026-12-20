import {
  FypSelector,
  type FeedCandidate,
  type FypReason,
  type FypState,
  type HighPlayEntry,
  type InteractionKind,
  type ViewerInteraction,
} from "@/lib/feed/fyp";

/**
 * POST /api/feed/select
 *
 * Server-side FYP slot selection. The caller sends the eligible candidate
 * games plus the viewer's persistent/session seen ids and taste signals. The
 * selector drains the unseen pool before ever touching the seen pool, so a
 * refresh with new games always surfaces unseen titles first.
 *
 * The endpoint is deliberately stateless: all feed state travels with the
 * request (including `state` from the previous pick), which keeps it safe on
 * Cloudflare Workers and lets the browser keep snappy local selection between
 * server checkpoints.
 */

const MAX_CANDIDATES = 1000;
const MAX_INTERACTIONS = 500;
const MAX_SEEN_IDS = 2000;

const VALID_KINDS: ReadonlySet<string> = new Set<InteractionKind>([
  "impression",
  "open",
  "play",
  "complete",
  "like",
  "unlike",
  "save",
  "unsave",
  "comment",
  "share",
  "skip",
  "not_interested",
  "hide_creator",
  "report",
]);

const VALID_REASONS: ReadonlySet<string> = new Set<FypReason>([
  "unseen_fresh",
  "unseen_ranked",
  "catalog_mix_older",
  "seen_fallback",
  "unseen_top_scored",
  "unseen_discovery_slot",
  "unseen_taste_match",
  "seen_fallback_cycle",
]);

function str(value: unknown, limit = 200): string {
  return typeof value === "string" ? value.slice(0, limit) : "";
}

function num(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function stringArray(value: unknown, max = MAX_SEEN_IDS): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string" && item.length > 0)
    .map((item) => item.slice(0, 200))
    .slice(0, max);
}

function candidateFrom(value: unknown): FeedCandidate | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const id = str(row.id, 80);
  if (!id) return null;

  return {
    id,
    title: str(row.title, 200),
    description: str(row.description, 2000),
    hashtags: stringArray(row.hashtags, 40),
    thumbnail_url: typeof row.thumbnail_url === "string" ? row.thumbnail_url.slice(0, 2000) : null,
    template_slug: typeof row.template_slug === "string" ? row.template_slug.slice(0, 80) : null,
    category: typeof row.category === "string" ? row.category.slice(0, 40) : null,
    creator_id: str(row.creator_id, 80),
    creator_username: typeof row.creator_username === "string" ? row.creator_username.slice(0, 80) : null,
    creator_country: typeof row.creator_country === "string" ? row.creator_country.slice(0, 2) : null,
    created_at: str(row.created_at, 40),
    status: typeof row.status === "string" ? row.status.slice(0, 40) : undefined,
    is_banned: row.is_banned === true,
    aspect_ratio: typeof row.aspect_ratio === "string" ? row.aspect_ratio.slice(0, 10) : undefined,
    game_code: typeof row.game_code === "string" ? row.game_code.slice(0, 2000) : "",
    likes_count: num(row.likes_count),
    saves_count: num(row.saves_count),
    plays: num(row.plays),
    active_play_seconds: num(row.active_play_seconds),
    replays: num(row.replays),
    impressions: num(row.impressions),
    opens: num(row.opens),
    skips: num(row.skips),
    completions: num(row.completions),
    comment_count: num(row.comment_count),
    share_count: num(row.share_count),
    recent_plays: num(row.recent_plays),
    recent_active_seconds: num(row.recent_active_seconds),
    country_impressions: num(row.country_impressions),
    country_plays: num(row.country_plays),
    country_completions: num(row.country_completions),
    country_skips: num(row.country_skips),
    country_active_seconds: num(row.country_active_seconds),
    country_likes: num(row.country_likes),
    country_saves: num(row.country_saves),
    report_count: num(row.report_count),
    spam_report_count: num(row.spam_report_count),
    clickbait_report_count: num(row.clickbait_report_count),
  };
}

function interactionFrom(value: unknown): ViewerInteraction | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const gameId = str(row.gameId, 80);
  const kind = str(row.kind, 30);
  if (!gameId || !VALID_KINDS.has(kind)) return null;

  return {
    gameId,
    kind: kind as InteractionKind,
    at: num(row.at) || Date.now(),
    value: typeof row.value === "number" ? row.value : undefined,
    tags: stringArray(row.tags, 40),
    template: typeof row.template === "string" ? row.template.slice(0, 80) : null,
    creatorId: str(row.creatorId, 80) || undefined,
  };
}

function highPlayFrom(value: unknown): HighPlayEntry | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const gameId = str(row.gameId, 80);
  if (!gameId) return null;

  return {
    gameId,
    tags: stringArray(row.tags, 40),
    template: typeof row.template === "string" ? row.template.slice(0, 80) : null,
    seconds: num(row.seconds),
    lastPlayedAt: num(row.lastPlayedAt) || undefined,
    sessions: num(row.sessions) || undefined,
  };
}

function stateFrom(value: unknown): Partial<FypState> | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>;
  return {
    step: num(row.step),
    unseenPicks: num(row.unseenPicks),
    mixPicks: num(row.mixPicks),
    servedIds: stringArray(row.servedIds, MAX_SEEN_IDS),
    servedCounts: (() => {
      const counts: Record<string, number> = {};
      const raw = row.servedCounts;
      if (raw && typeof raw === "object") {
        for (const [id, count] of Object.entries(raw as Record<string, unknown>)) {
          const value = num(count);
          if (value > 0) counts[id.slice(0, 200)] = value;
        }
      }
      return counts;
    })(),
    recentTemplates: stringArray(row.recentTemplates, 20),
    recentCreators: stringArray(row.recentCreators, 20),
    recentShownIds: stringArray(row.recentShownIds, 20),
    lastGameId: str(row.lastGameId, 80) || null,
  };
}

export async function POST(request: Request) {
  let body: Record<string, unknown>;

  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object") {
      return Response.json({ error: "Invalid request body." }, { status: 400 });
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const rawCandidates = Array.isArray(body.candidates) ? body.candidates : [];
  const candidates = rawCandidates
    .slice(0, MAX_CANDIDATES)
    .map(candidateFrom)
    .filter((game): game is FeedCandidate => game !== null);

  if (candidates.length === 0) {
    return Response.json(
      { error: "No eligible candidates were supplied." },
      { status: 400 },
    );
  }

  const viewerRow =
    body.viewer && typeof body.viewer === "object"
      ? (body.viewer as Record<string, unknown>)
      : {};

  const seenAt = new Map<string, number>();
  if (body.seenAt && typeof body.seenAt === "object") {
    for (const [id, timestamp] of Object.entries(body.seenAt as Record<string, unknown>)) {
      if (typeof id === "string" && id.length <= 200 && Number.isFinite(Number(timestamp))) {
        seenAt.set(id, Number(timestamp));
      }
    }
  }
  for (const id of stringArray(body.seenGameIds)) {
    if (!seenAt.has(id)) seenAt.set(id, Date.now());
  }

  const selector = new FypSelector({
    candidates,
    viewer: {
      userId: typeof body.userId === "string" ? body.userId.slice(0, 80) : null,
      country:
        typeof viewerRow.country === "string"
          ? viewerRow.country.slice(0, 2).toUpperCase()
          : null,
      locale:
        typeof viewerRow.locale === "string" ? viewerRow.locale.slice(0, 20) : null,
      likedIds: new Set(stringArray(viewerRow.likedIds)),
      savedIds: new Set(stringArray(viewerRow.savedIds)),
      highPlay: (Array.isArray(viewerRow.highPlay) ? viewerRow.highPlay : [])
        .slice(0, 200)
        .map(highPlayFrom)
        .filter((entry): entry is HighPlayEntry => entry !== null),
      interactions: (Array.isArray(viewerRow.interactions) ? viewerRow.interactions : [])
        .slice(0, MAX_INTERACTIONS)
        .map(interactionFrom)
        .filter((entry): entry is ViewerInteraction => entry !== null),
      sessionInteractions: (
        Array.isArray(viewerRow.sessionInteractions)
          ? viewerRow.sessionInteractions
          : []
      )
        .slice(0, MAX_INTERACTIONS)
        .map(interactionFrom)
        .filter((entry): entry is ViewerInteraction => entry !== null),
      hiddenGameIds: new Set(stringArray(viewerRow.hiddenGameIds)),
      hiddenCreatorIds: new Set(stringArray(viewerRow.hiddenCreatorIds)),
    },
    seenAt,
    sessionSeenIds: new Set(stringArray(body.sessionSeenIds)),
    seed: str(body.seed, 200) || "default",
    now: Date.now(),
    discoveryEvery: Math.max(1, Math.min(10, num(body.discoveryEvery) || 3)),
    mixEvery: Math.max(2, Math.min(10, num(body.mixEvery) || 4)),
    initialState: stateFrom(body.state),
  });

  const force =
    body.force &&
    typeof body.force === "object" &&
    VALID_REASONS.has(str((body.force as Record<string, unknown>).reason, 40))
      ? {
          gameId: str((body.force as Record<string, unknown>).gameId, 80),
          reason: str((body.force as Record<string, unknown>).reason, 40) as FypReason,
        }
      : undefined;

  const decision = selector.next(
    force && force.gameId ? force : undefined,
  );

  if (!decision) {
    return Response.json(
      { error: "No eligible games remain.", debug: selector.debug() },
      { status: 404 },
    );
  }

  return Response.json(
    {
      decision,
      state: selector.state(),
      debug: selector.debug(),
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
