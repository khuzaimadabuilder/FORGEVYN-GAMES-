/**
 * Recently-seen game ids for anti-repeat feed ordering. Local storage covers
 * logged-out and new visitors; Supabase covers signed-in history across tabs
 * and devices. Writes are batched by the feed page.
 */

const STORAGE_KEY = "forgevyn:feed-history:v1";
const MAX_LOCAL_ENTRIES = 200;
const MAX_AGE_MS = 48 * 60 * 60 * 1000;

type LocalEntry = { id: string; at: number };

export function loadLocalSeenMap(now = Date.now()): Map<string, number> {
  const seen = new Map<string, number>();

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return seen;

    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return seen;

    for (const entry of parsed as LocalEntry[]) {
      if (
        entry &&
        typeof entry.id === "string" &&
        typeof entry.at === "number" &&
        now - entry.at <= MAX_AGE_MS
      ) {
        const previous = seen.get(entry.id) ?? 0;
        if (entry.at > previous) seen.set(entry.id, entry.at);
      }
    }
    return seen;
  } catch {
    return seen;
  }
}

export function loadLocalSeen(now = Date.now()): Set<string> {
  return new Set(loadLocalSeenMap(now).keys());
}

export function saveLocalSeen(ids: string[], now = Date.now()): void {
  if (ids.length === 0) return;

  try {
    const existing: LocalEntry[] = [];
    const raw = window.localStorage.getItem(STORAGE_KEY);

    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const entry of parsed as LocalEntry[]) {
          if (
            entry &&
            typeof entry.id === "string" &&
            typeof entry.at === "number" &&
            now - entry.at <= MAX_AGE_MS
          ) {
            existing.push(entry);
          }
        }
      }
    }

    const byId = new Map(existing.map((entry) => [entry.id, entry.at]));
    for (const id of ids) byId.set(id, now);

    const next = [...byId.entries()]
      .map(([id, at]) => ({ id, at }))
      .sort((a, b) => b.at - a.at)
      .slice(0, MAX_LOCAL_ENTRIES);

    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Anti-repeat is best-effort; storage can be disabled by the browser.
  }
}
