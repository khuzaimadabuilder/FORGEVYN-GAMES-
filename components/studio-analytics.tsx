"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  Bookmark,
  Clock3,
  Gamepad2,
  Heart,
  Play,
  RefreshCw,
} from "lucide-react";
import { supabase } from "@/lib/supabase/client";

type GameRow = {
  id: string;
  title: string;
  thumbnail_url: string | null;
  likes_count: number;
  saves_count: number;
  status: string;
  created_at: string;
};

type PlayStatRow = {
  game_id: string;
  plays: number | string;
  active_play_seconds: number | string;
};

type AnalyticsRow = {
  id: string;
  title: string;
  thumbnail: string | null;
  status: string;
  plays: number;
  activeMinutes: number;
  likes: number;
  saves: number;
};

function num(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function formatCount(value: number): string {
  return value.toLocaleString("en-US");
}

function formatMinutes(value: number): string {
  return value.toLocaleString("en-US", { maximumFractionDigits: 1 });
}

export function StudioAnalytics({ developerId }: { developerId: string }) {
  const [rows, setRows] = useState<AnalyticsRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);

  const retry = useCallback(() => {
    setRefreshToken((token) => token + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      setLoading(true);
      setError(null);

      const [gamesResult, statsResult] = await Promise.all([
        supabase
          .from("games")
          .select(
            "id, title, thumbnail_url, likes_count, saves_count, status, created_at",
          )
          .eq("creator_id", developerId)
          .order("created_at", { ascending: false })
          .limit(200),
        supabase
          .from("game_play_stats")
          .select("game_id, plays, active_play_seconds")
          .eq("creator_id", developerId),
      ]);

      if (cancelled) return;

      if (gamesResult.error || statsResult.error) {
        setError(
          gamesResult.error?.message ??
            statsResult.error?.message ??
            "Could not load analytics.",
        );
        setLoading(false);
        return;
      }

      const statsByGame = new Map<string, PlayStatRow>();
      for (const stat of (statsResult.data ?? []) as PlayStatRow[]) {
        statsByGame.set(stat.game_id, stat);
      }

      const merged = ((gamesResult.data ?? []) as GameRow[]).map((game) => {
        const stat = statsByGame.get(game.id);
        return {
          id: game.id,
          title: game.title,
          thumbnail: game.thumbnail_url,
          status: game.status,
          plays: num(stat?.plays),
          activeMinutes: round1(num(stat?.active_play_seconds) / 60),
          likes: num(game.likes_count),
          saves: num(game.saves_count),
        };
      });

      merged.sort((a, b) => b.plays - a.plays);

      setRows(merged);
      setLoading(false);
    }

    void load();

    return () => {
      cancelled = true;
    };
  }, [developerId, refreshToken]);

  const totalGames = rows.length;
  const totalPlays = rows.reduce((sum, row) => sum + row.plays, 0);
  const totalActiveMinutes = round1(
    rows.reduce((sum, row) => sum + row.activeMinutes, 0),
  );
  const totalLikes = rows.reduce((sum, row) => sum + row.likes, 0);
  const totalSaves = rows.reduce((sum, row) => sum + row.saves, 0);

  return (
    <div className="mt-8">
      <div className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-white">Analytics</h2>
            <p className="mt-1 text-xs text-slate-400">
              Plays, active play time, likes and saves across your games.
            </p>
          </div>
          <span className="rounded-full border border-white/[0.08] bg-white/[0.04] px-3 py-1 text-xs text-slate-300">
            {loading
              ? "Loading…"
              : `${formatCount(totalGames)} game${totalGames === 1 ? "" : "s"}`}
          </span>
        </div>

        {error ? (
          <ErrorState message={error} onRetry={retry} />
        ) : loading ? (
          <SummarySkeleton />
        ) : (
          <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            <SummaryCard
              icon={<Gamepad2 className="h-3.5 w-3.5" />}
              label="Games"
              value={formatCount(totalGames)}
            />
            <SummaryCard
              icon={<Play className="h-3.5 w-3.5" />}
              label="Plays"
              value={formatCount(totalPlays)}
            />
            <SummaryCard
              icon={<Clock3 className="h-3.5 w-3.5" />}
              label="Active minutes"
              value={formatMinutes(totalActiveMinutes)}
            />
            <SummaryCard
              icon={<Heart className="h-3.5 w-3.5" />}
              label="Likes"
              value={formatCount(totalLikes)}
            />
            <SummaryCard
              icon={<Bookmark className="h-3.5 w-3.5" />}
              label="Saves"
              value={formatCount(totalSaves)}
            />
          </div>
        )}
      </div>

      {!error && (
        <section className="mt-6 rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-medium text-white">
              Per-game performance
            </h3>
            {!loading && rows.length > 0 && (
              <span className="text-[11px] text-slate-500">
                Sorted by plays
              </span>
            )}
          </div>

          {loading ? (
            <ListSkeleton />
          ) : rows.length === 0 ? (
            <div className="mt-4 rounded-xl border border-dashed border-white/10 p-8 text-center">
              <Gamepad2 className="mx-auto h-6 w-6 text-slate-500" />
              <p className="mt-2 text-xs text-slate-500">
                No games yet. Deploy a game through MCP to see analytics here.
              </p>
            </div>
          ) : (
            <ul className="mt-4 space-y-2">
              {rows.map((row) => (
                <GameAnalyticsRow key={row.id} row={row} />
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

function SummaryCard({
  icon,
  label,
  value,
}: {
  icon: ReactNode;
  label: string;
  value: string;
}) {
  return (
    <div className="rounded-xl border border-white/[0.06] bg-black/20 p-4">
      <p className="flex items-center gap-1.5 text-xs text-slate-400">
        <span className="text-accent">{icon}</span>
        {label}
      </p>
      <p className="mt-2 text-xl font-semibold text-white">{value}</p>
    </div>
  );
}

function GameAnalyticsRow({ row }: { row: AnalyticsRow }) {
  return (
    <li className="rounded-xl border border-white/[0.06] bg-black/20 p-3 sm:p-4">
      <div className="flex items-start gap-3">
        <div className="aspect-[9/16] w-10 shrink-0 overflow-hidden rounded-lg border border-white/[0.08] bg-white/[0.04] sm:w-12">
          {row.thumbnail ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={row.thumbnail}
              alt={`${row.title} thumbnail`}
              className="h-full w-full object-cover"
            />
          ) : (
            <span className="flex h-full w-full items-center justify-center text-slate-500">
              <Gamepad2 className="h-4 w-4" />
            </span>
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <p className="truncate text-sm font-medium text-white">
              {row.title}
            </p>
            <StatusBadge status={row.status} />
          </div>

          <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-4">
            <Metric
              icon={<Play className="h-3 w-3" />}
              label="Plays"
              value={formatCount(row.plays)}
            />
            <Metric
              icon={<Clock3 className="h-3 w-3" />}
              label="Active min"
              value={formatMinutes(row.activeMinutes)}
            />
            <Metric
              icon={<Heart className="h-3 w-3" />}
              label="Likes"
              value={formatCount(row.likes)}
            />
            <Metric
              icon={<Bookmark className="h-3 w-3" />}
              label="Saves"
              value={formatCount(row.saves)}
            />
          </dl>
        </div>
      </div>
    </li>
  );
}

function Metric({
  icon,
  label,
  value,
}: {
  icon: ReactNode;
  label: string;
  value: string;
}) {
  return (
    <div className="min-w-0">
      <dt className="flex items-center gap-1 text-[10px] uppercase tracking-wide text-slate-500">
        {icon}
        {label}
      </dt>
      <dd className="mt-0.5 truncate text-xs font-medium text-slate-200">
        {value}
      </dd>
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const style =
    status === "published"
      ? "border-accent/30 bg-accent/10 text-accent"
      : status === "banned"
        ? "border-rose-400/30 bg-rose-500/10 text-rose-200"
        : "border-white/10 bg-white/5 text-slate-400";

  return (
    <span
      className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${style}`}
    >
      {status}
    </span>
  );
}

function SummarySkeleton() {
  return (
    <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
      {Array.from({ length: 5 }, (_, index) => (
        <div key={index} className="skeleton-shimmer h-20 rounded-xl" />
      ))}
    </div>
  );
}

function ListSkeleton() {
  return (
    <div className="mt-4 space-y-2">
      {Array.from({ length: 4 }, (_, index) => (
        <div key={index} className="skeleton-shimmer h-20 rounded-xl" />
      ))}
    </div>
  );
}

function ErrorState({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  return (
    <div className="mt-5 flex flex-col gap-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-300 sm:flex-row sm:items-center sm:justify-between">
      <p className="min-w-0">{message}</p>
      <button
        type="button"
        onClick={onRetry}
        className="flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-1.5 font-medium text-rose-200 transition hover:bg-rose-500/20 active:scale-95"
      >
        <RefreshCw className="h-3.5 w-3.5" />
        Retry
      </button>
    </div>
  );
}
