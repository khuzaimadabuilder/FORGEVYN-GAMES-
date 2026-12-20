"use client";

import { supabase } from "@/lib/supabase/client";

/**
 * Device-local game progress for signed-out players.
 *
 * The sandboxed game iframe can't use real localStorage; the host bridge
 * mirrors its writes here through STORAGE_* postMessages. When a player signs
 * in, mergeLocalGameSaves() folds the device copy into Supabase without
 * lowering any already-saved value (high-score keys only ever increase).
 */

const PREFIX = "forgevyn:game-saves:";
const MAX_KEYS = 200;
const MAX_VALUE = 100000;

function keyFor(gameId: string): string {
  return `${PREFIX}${gameId}`;
}

export function loadLocalGameSaves(gameId: string): Record<string, string> {
  if (typeof window === "undefined") return {};

  try {
    const raw = window.localStorage.getItem(keyFor(gameId));
    if (!raw) return {};

    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};

    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof key !== "string" || key.length === 0 || key.length > 200) continue;
      if (typeof value !== "string") continue;
      result[key] = value.slice(0, MAX_VALUE);
      if (Object.keys(result).length >= MAX_KEYS) break;
    }
    return result;
  } catch {
    return {};
  }
}

export function saveLocalGameSaves(
  gameId: string,
  saves: Record<string, string>,
): void {
  if (typeof window === "undefined") return;

  try {
    const trimmed: Record<string, string> = {};
    for (const [key, value] of Object.entries(saves).slice(0, MAX_KEYS)) {
      trimmed[key] = String(value).slice(0, MAX_VALUE);
    }
    window.localStorage.setItem(keyFor(gameId), JSON.stringify(trimmed));
  } catch {
    // Personalization is best-effort; storage can be disabled.
  }
}

export function writeLocalGameSave(
  gameId: string,
  key: string,
  value: string,
): Record<string, string> {
  const next = { ...loadLocalGameSaves(gameId), [key]: value.slice(0, MAX_VALUE) };
  saveLocalGameSaves(gameId, next);
  return next;
}

export function deleteLocalGameSave(gameId: string, key: string): Record<string, string> {
  const next = loadLocalGameSaves(gameId);
  delete next[key];
  saveLocalGameSaves(gameId, next);
  return next;
}

export function clearLocalGameSaves(gameId: string): void {
  saveLocalGameSaves(gameId, {});
}

function isHighScoreKey(key: string): boolean {
  return /high|best|score|level|unlocked|star/i.test(key);
}

function numericValue(value: string): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Fold device-local progress into Supabase. Never lowers an existing value. */
export async function mergeLocalGameSaves(
  userId: string,
  gameId: string,
): Promise<Record<string, string>> {
  const local = loadLocalGameSaves(gameId);
  const serverMap: Record<string, string> = {};

  try {
    const { data } = await supabase
      .from("game_saves")
      .select("key, value")
      .eq("user_id", userId)
      .eq("game_id", gameId);

    for (const row of data ?? []) {
      if (typeof row.key === "string") {
        serverMap[row.key] = typeof row.value === "string" ? row.value : "";
      }
    }
  } catch {
    // Fall back to the device copy when Supabase is unreachable.
  }

  const merged: Record<string, string> = { ...serverMap };

  for (const [key, deviceValue] of Object.entries(local)) {
    const serverValue = merged[key];
    if (serverValue === undefined) {
      merged[key] = deviceValue;
      continue;
    }

    if (isHighScoreKey(key)) {
      const a = numericValue(serverValue);
      const b = numericValue(deviceValue);
      if (a !== null && b !== null) {
        if (b > a) merged[key] = deviceValue;
      } else if (deviceValue.length > serverValue.length) {
        merged[key] = deviceValue;
      }
    }
    // Non-score keys deliberately keep the server copy to avoid stale unlocks.
  }

  const rowsToUpsert = Object.entries(merged)
    .filter(([key, value]) => serverMap[key] !== value)
    .map(([key, value]) => ({
      user_id: userId,
      game_id: gameId,
      key,
      value,
      updated_at: new Date().toISOString(),
    }));

  if (rowsToUpsert.length > 0) {
    await supabase.from("game_saves").upsert(rowsToUpsert);
  }

  saveLocalGameSaves(gameId, merged);
  return merged;
}
