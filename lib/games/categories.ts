/**
 * Canonical game categories.
 *
 * Shared by the MCP deploy/update tools, Studio Library editing, Search
 * filters and the discovery ranking so every surface agrees on the values.
 * Stored in `public.games.category` (text, nullable).
 */

export const GAME_CATEGORIES = [
  "arcade",
  "action",
  "puzzle",
  "runner",
  "shooter",
  "casual",
  "strategy",
  "other",
] as const;

export type GameCategory = (typeof GAME_CATEGORIES)[number];

export const GAME_CATEGORY_LABELS: Record<GameCategory, string> = {
  arcade: "Arcade",
  action: "Action",
  puzzle: "Puzzle",
  runner: "Runner",
  shooter: "Shooter",
  casual: "Casual",
  strategy: "Strategy",
  other: "Other",
};

export function isGameCategory(value: unknown): value is GameCategory {
  return (
    typeof value === "string" &&
    (GAME_CATEGORIES as readonly string[]).includes(value)
  );
}

/** Trim/lowercase an input; returns null for empty or invalid values. */
export function normalizeGameCategory(value: unknown): GameCategory | null {
  if (typeof value !== "string") return null;
  const cleaned = value.trim().toLowerCase();
  if (!cleaned) return null;
  return isGameCategory(cleaned) ? cleaned : null;
}
