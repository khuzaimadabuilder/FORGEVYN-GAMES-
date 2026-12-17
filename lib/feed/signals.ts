/**
 * Local feed signal storage.
 *
 * Signed-in viewers have their history stored in Supabase (feed_events, likes,
 * saves, comments, play sessions). Logged-out viewers still get personalization
 * from this local log so refreshing the page keeps learning from their swipes,
 * dwell time, likes and saves. Hidden games / creators are kept locally for
 * everyone so "Not interested" applies instantly even if the network is slow.
 */

import type { InteractionKind, ViewerInteraction } from "./ranking";

const LOCAL_STATE_KEY = "forgevyn:feed-signals:v1";
const ANON_ID_KEY = "forgevyn:anon-id:v1";
const SESSION_ID_KEY = "forgevyn:feed-session:v1";

const MAX_LOCAL_INTERACTIONS = 400;
const MAX_AGE_MS = 60 * 24 * 60 * 60 * 1000;

export type StoredInteraction = ViewerInteraction;

export type LocalFeedState = {
  interactions: StoredInteraction[];
  hiddenGameIds: string[];
  hiddenCreatorIds: string[];
  updatedAt: number;
};

type RawLocalState = {
  interactions?: unknown;
  hiddenGameIds?: unknown;
  hiddenCreatorIds?: unknown;
  updatedAt?: unknown;
};

function emptyState(): LocalFeedState {
  return {
    interactions: [],
    hiddenGameIds: [],
    hiddenCreatorIds: [],
    updatedAt: 0,
  };
}

function sanitizeKind(value: unknown): InteractionKind | null {
  switch (value) {
    case "impression":
    case "open":
    case "play":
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
    default:
      return null;
  }
}

function readRaw(): LocalFeedState {
  if (typeof window === "undefined") return emptyState();

  try {
    const raw = window.localStorage.getItem(LOCAL_STATE_KEY);
    if (!raw) return emptyState();

    const parsed = JSON.parse(raw) as RawLocalState;
    if (!parsed || typeof parsed !== "object") return emptyState();

    const now = Date.now();
    const interactions: StoredInteraction[] = [];

    if (Array.isArray(parsed.interactions)) {
      for (const item of parsed.interactions) {
        if (!item || typeof item !== "object") continue;
        const row = item as Record<string, unknown>;
        const gameId = typeof row.gameId === "string" ? row.gameId : "";
        const kind = sanitizeKind(row.kind);
        const at = typeof row.at === "number" ? row.at : 0;

        if (!gameId || !kind || !at || now - at > MAX_AGE_MS) continue;

        interactions.push({
          gameId,
          kind,
          at,
          value: typeof row.value === "number" ? row.value : undefined,
          tags: Array.isArray(row.tags)
            ? row.tags.filter((tag): tag is string => typeof tag === "string")
            : undefined,
          template: typeof row.template === "string" ? row.template : null,
          creatorId: typeof row.creatorId === "string" ? row.creatorId : undefined,
        });
      }
    }

    const strings = (value: unknown): string[] =>
      Array.isArray(value)
        ? value.filter((entry): entry is string => typeof entry === "string")
        : [];

    return {
      interactions: interactions
        .sort((a, b) => a.at - b.at)
        .slice(-MAX_LOCAL_INTERACTIONS),
      hiddenGameIds: strings(parsed.hiddenGameIds),
      hiddenCreatorIds: strings(parsed.hiddenCreatorIds),
      updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : 0,
    };
  } catch {
    return emptyState();
  }
}

function writeRaw(state: LocalFeedState): void {
  if (typeof window === "undefined") return;

  try {
    window.localStorage.setItem(
      LOCAL_STATE_KEY,
      JSON.stringify({ ...state, updatedAt: Date.now() }),
    );
  } catch {
    // Personalization is best-effort; storage can be disabled.
  }
}

export function loadLocalFeedState(): LocalFeedState {
  return readRaw();
}

export function appendLocalInteraction(entry: StoredInteraction): void {
  if (typeof window === "undefined") return;

  const state = readRaw();
  const now = Date.now();
  state.interactions = [...state.interactions, entry]
    .filter((item) => now - item.at <= MAX_AGE_MS)
    .sort((a, b) => a.at - b.at)
    .slice(-MAX_LOCAL_INTERACTIONS);
  writeRaw(state);
}

export function appendLocalHidden(options: {
  gameId?: string;
  creatorId?: string;
}): void {
  if (typeof window === "undefined") return;

  const state = readRaw();
  const hiddenGames = new Set(state.hiddenGameIds);
  const hiddenCreators = new Set(state.hiddenCreatorIds);

  if (options.gameId) hiddenGames.add(options.gameId);
  if (options.creatorId) hiddenCreators.add(options.creatorId);

  state.hiddenGameIds = [...hiddenGames].slice(-300);
  state.hiddenCreatorIds = [...hiddenCreators].slice(-100);
  writeRaw(state);
}

/** Stable anonymous device id so logged-out personalization works server-side. */
export function getOrCreateAnonId(): string {
  if (typeof window === "undefined") return "";

  try {
    const existing = window.localStorage.getItem(ANON_ID_KEY);
    if (existing && existing.length >= 8) return existing;

    const generated =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `anon-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

    window.localStorage.setItem(ANON_ID_KEY, generated);
    return generated;
  } catch {
    return "";
  }
}

/** Per-tab feed session id; changes when the tab is closed. */
export function getFeedSessionId(): string {
  if (typeof window === "undefined") return "";

  try {
    const existing = window.sessionStorage.getItem(SESSION_ID_KEY);
    if (existing) return existing;

    const generated =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `session-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

    window.sessionStorage.setItem(SESSION_ID_KEY, generated);
    return generated;
  } catch {
    return `session-${Date.now().toString(36)}`;
  }
}

export type FeedDevice = "mobile" | "tablet" | "desktop";

export function detectFeedDevice(): FeedDevice {
  if (typeof navigator === "undefined") return "desktop";

  const ua = navigator.userAgent ?? "";
  if (/iPad|Tablet|PlayBook|Silk/i.test(ua)) return "tablet";
  if (/Mobi|Android|iPhone|iPod/i.test(ua)) return "mobile";
  return "desktop";
}
