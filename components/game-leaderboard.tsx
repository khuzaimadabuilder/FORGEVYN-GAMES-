"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, Loader, Trophy } from "lucide-react";
import { supabase } from "@/lib/supabase/client";

type ScoreRow = {
  user_id: string;
  best_score: number;
  best_level: number;
  username: string | null;
  display_name: string | null;
  avatar_url: string | null;
};

function setupMessage(code?: string): string | null {
  if (code === "42P01" || code === "PGRST205" || code === "42883" || code === "PGRST202") {
    return "Leaderboards aren't set up yet. Ask the admin to run the game-progress migration.";
  }
  return null;
}

/** Small, read-only top-scores list. Anyone can read; only the host can submit. */
export function GameLeaderboard({
  gameId,
  refreshKey,
}: {
  gameId: string;
  refreshKey: number;
}) {
  const [rows, setRows] = useState<ScoreRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      setLoading(true);
      setError(null);

      const { data, error: fetchError } = await supabase
        .from("game_scores")
        .select("user_id, best_score, best_level")
        .eq("game_id", gameId)
        .order("best_score", { ascending: false })
        .limit(10);

      if (cancelled) return;

      if (fetchError) {
        setError(setupMessage(fetchError.code) ?? "Could not load scores right now.");
        setLoading(false);
        return;
      }

      const scores = (data ?? []) as Array<{
        user_id: string;
        best_score: number;
        best_level: number;
      }>;

      if (scores.length === 0) {
        setRows([]);
        setLoading(false);
        return;
      }

      const { data: profiles } = await supabase
        .from("profiles")
        .select("id, username, display_name, avatar_url")
        .in("id", scores.map((row) => row.user_id));

      if (cancelled) return;

      const profileById = new Map(
        (profiles ?? []).map((profile) => [profile.id, profile]),
      );

      setRows(
        scores.map((row) => {
          const profile = profileById.get(row.user_id);
          return {
            user_id: row.user_id,
            best_score: Number(row.best_score) || 0,
            best_level: Number(row.best_level) || 0,
            username: profile?.username ?? null,
            display_name: profile?.display_name ?? null,
            avatar_url: profile?.avatar_url ?? null,
          };
        }),
      );
      setLoading(false);
    }

    queueMicrotask(() => void load());

    return () => {
      cancelled = true;
    };
  }, [gameId, refreshKey]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 border-b border-white/[0.06] px-4 py-3">
        <Trophy className="h-4 w-4 text-accent" />
        <h3 className="text-sm font-semibold text-white">Top scores</h3>
      </div>

      {loading ? (
        <div className="flex flex-1 items-center justify-center">
          <Loader className="h-5 w-5 animate-spin text-accent" />
        </div>
      ) : error ? (
        <div className="m-4 flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      ) : rows.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
          <Trophy className="h-8 w-8 text-slate-600" />
          <p className="text-sm font-medium text-white">No scores yet</p>
          <p className="text-xs text-slate-500">
            Be the first to set a high score on this game.
          </p>
        </div>
      ) : (
        <ol className="flex-1 overflow-y-auto p-2">
          {rows.map((row, index) => (
            <li
              key={row.user_id}
              className="flex items-center gap-3 rounded-xl px-2 py-2 odd:bg-white/[0.02]"
            >
              <span className="w-5 text-center text-xs font-semibold text-slate-500">
                {index + 1}
              </span>
              <span className="flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/10 bg-white/5 text-[10px] font-semibold text-slate-300">
                {row.avatar_url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={row.avatar_url} alt="" className="h-full w-full object-cover" />
                ) : (
                  (row.display_name ?? row.username ?? "?").slice(0, 1).toUpperCase()
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs font-medium text-white">
                  {row.display_name ?? row.username ?? "Player"}
                </span>
                {row.best_level > 0 && (
                  <span className="block text-[10px] text-slate-500">
                    Level {row.best_level}
                  </span>
                )}
              </span>
              <span className="text-xs font-semibold text-accent">
                {row.best_score.toLocaleString()}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
