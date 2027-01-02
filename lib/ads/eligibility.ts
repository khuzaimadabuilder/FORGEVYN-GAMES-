/**
 * Server-side eligibility checks for a 6-scroll feed ad card.
 * The browser may only suggest up to 6 game IDs; the server re-verifies every
 * one against public.games (published, non-banned, unique, non-self-play).
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { VIGNETTE_GAMES_PER_AD } from "./config";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function resolveEligibleGroupGames(
  admin: SupabaseClient,
  inputGameIds: unknown,
  viewerId: string | null,
): Promise<string[]> {
  if (!Array.isArray(inputGameIds)) return [];

  const unique: string[] = [];
  for (const raw of inputGameIds) {
    if (typeof raw !== "string" || !UUID_RE.test(raw)) continue;
    if (!unique.includes(raw)) unique.push(raw);
    if (unique.length >= VIGNETTE_GAMES_PER_AD) break;
  }

  if (unique.length === 0) return [];

  const { data, error } = await admin
    .from("games")
    .select("id, creator_id, status, is_banned")
    .in("id", unique);

  if (error || !data) return [];

  const eligibleById = new Map<string, string>();
  for (const game of data as Array<{
    id: string;
    creator_id: string;
    status: string;
    is_banned: boolean;
  }>) {
    if (game.status !== "published" || game.is_banned) continue;
    if (viewerId && game.creator_id === viewerId) continue;
    eligibleById.set(game.id, game.id);
  }

  return unique.filter((id) => eligibleById.has(id));
}
