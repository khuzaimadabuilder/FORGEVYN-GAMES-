"use client";

import Link from "next/link";
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
} from "react";
import {
  AlertTriangle,
  Bookmark,
  CheckCircle2,
  Flag,
  Gamepad2,
  Heart,
  Info,
  Loader,
  MessageSquare,
  Play,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import type { User } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase/client";
import { useAuth } from "@/components/auth-modal";
import {
  GameCrashFallback,
  GameErrorBoundary,
} from "@/components/game-error-boundary";
import { injectCrashBridge, logGameCrash } from "@/lib/game-crash";
import { injectHostBridge } from "@/lib/game-host-bridge";
import { GameComments } from "@/components/game-comments";
import { ClickButton } from "@/components/click-button";
import {
  FORGEVYN_REPORT_REASONS,
  type ForgeVynReportReason,
} from "@/lib/mcp/spec";
import { loadFeed, recordFeedViews } from "@/lib/feed/client";
import { saveLocalSeen } from "@/lib/feed/history";
import type { FeedCandidate } from "@/lib/feed/ranking";

/**
 * Discovery Feed
 * - One strict vertical feed: every card lives in a 9:16 container.
 * - Live games straight from Supabase (published only, enforced by RLS).
 * - Likes and saves are persisted in game_likes / saved_games, with
 *   optimistic UI and rollback if the request fails.
 * - Search supports plain words (title match) and #hashtags (tag match).
 * - Cards open an in-page iframe player built from each game's `game_code`
 *   (a URL opens directly, raw HTML is rendered with srcDoc).
 */

type FeedGame = FeedCandidate;

type ReactionKind = "liked" | "saved";

type ReactionSets = {
  userId: string;
  liked: Set<string>;
  saved: Set<string>;
};

const EMPTY_IDS: ReadonlySet<string> = new Set();

const REPORT_REASONS = FORGEVYN_REPORT_REASONS;

type ReportReason = ForgeVynReportReason;

function formatCount(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return String(value);
}

function thumbnailStyle(game: FeedGame): CSSProperties {
  if (game.thumbnail_url) {
    return {
      backgroundImage: `url("${game.thumbnail_url}")`,
      backgroundSize: "cover",
      backgroundPosition: "center",
    };
  }

  return { background: "linear-gradient(135deg, #0e1a2e 0%, #10281c 100%)" };
}

function applyCountDelta(
  game: FeedGame,
  kind: ReactionKind,
  delta: number,
): FeedGame {
  if (kind === "liked") {
    return { ...game, likes_count: Math.max(0, game.likes_count + delta) };
  }

  return { ...game, saves_count: Math.max(0, game.saves_count + delta) };
}

function flipReaction(
  current: ReactionSets | null,
  userId: string,
  kind: ReactionKind,
  gameId: string,
  active: boolean,
): ReactionSets | null {
  if (!current || current.userId !== userId) return current;

  const next = new Set(current[kind]);
  if (active) next.add(gameId);
  else next.delete(gameId);

  return { ...current, [kind]: next };
}

function reactionErrorMessage(error: { code?: string; message?: string }): string {
  if (error.code === "42P01" || error.code === "PGRST205") {
    return "Likes and saves aren't set up yet — run supabase/game-likes-saves.sql in the Supabase SQL editor.";
  }

  if (error.code === "23503") {
    return "That game is no longer available.";
  }

  return "Couldn't update that just now. Please try again.";
}

function reportErrorMessage(error: { code?: string; message?: string }): string {
  if (error.code === "42P01" || error.code === "PGRST205") {
    return "Reporting isn't set up yet — run supabase/game-reports-crash-logs.sql in the Supabase SQL editor.";
  }

  if (error.code === "23503") {
    return "That game is no longer available.";
  }

  if (error.code === "23514") {
    return "Please choose a valid reason.";
  }

  if (error.code === "42501") {
    return "You need to be signed in to report a game.";
  }

  return "Couldn't send the report just now. Please try again.";
}

export default function FeedPage() {
  const { user, openAuthModal } = useAuth();
  const userId = user?.id ?? null;

  const [games, setGames] = useState<FeedGame[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [activeGame, setActiveGame] = useState<FeedGame | null>(null);
  const [reportGame, setReportGame] = useState<FeedGame | null>(null);

  const [reactions, setReactions] = useState<ReactionSets | null>(null);
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const [reactionError, setReactionError] = useState<string | null>(null);

  const seenRef = useRef<Set<string>>(new Set());
  const pendingViewsRef = useRef<Set<string>>(new Set());
  const viewTimerRef = useRef<number | null>(null);

  const flushViews = useCallback(() => {
    if (viewTimerRef.current !== null) {
      window.clearTimeout(viewTimerRef.current);
      viewTimerRef.current = null;
    }

    if (!userId) return;

    const ids = [...pendingViewsRef.current];
    if (ids.length === 0) return;

    pendingViewsRef.current.clear();
    void recordFeedViews(userId, ids).catch(() => {
      // History is best-effort; local storage still prevents repeats.
    });
  }, [userId]);

  // Ranking happens once per load/sign-in: likes, saves, hold time, reports and
  // recent history are combined into the final order before cards render.
  const load = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      const result = await loadFeed(userId);
      setGames(result.games);
      setReactions(
        userId
          ? {
              userId,
              liked: new Set(result.likedIds),
              saved: new Set(result.savedIds),
            }
          : null,
      );
      seenRef.current = new Set(result.seenIds);

      // feedUrl from the MCP deploy/update tools opens the game directly.
      const gameId = new URLSearchParams(window.location.search).get("game");
      const linked = gameId ? result.games.find((game) => game.id === gameId) : null;
      if (linked) setActiveGame(linked);
    } catch (loadError) {
      setError(
        loadError instanceof Error ? loadError.message : "Could not load the feed.",
      );
    } finally {
      setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    // Defer the initial fetch so the effect body never sets state synchronously.
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

  // Flush any impressions that were never timer-flushed (tab close/navigation).
  useEffect(
    () => () => {
      if (viewTimerRef.current !== null) {
        window.clearTimeout(viewTimerRef.current);
      }
      if (userId && pendingViewsRef.current.size > 0) {
        void recordFeedViews(userId, [...pendingViewsRef.current]);
      }
    },
    [userId],
  );

  const markSeen = useCallback(
    (gameId: string) => {
      if (seenRef.current.has(gameId)) return;

      seenRef.current.add(gameId);
      pendingViewsRef.current.add(gameId);
      saveLocalSeen([gameId]);

      if (viewTimerRef.current !== null) window.clearTimeout(viewTimerRef.current);
      viewTimerRef.current = window.setTimeout(() => {
        void flushViews();
      }, 4000);
    },
    [flushViews],
  );

  // Used by the retry buttons (event handlers may set state directly).
  function retryFetch() {
    void load();
  }

  const activeReactions =
    user && reactions && reactions.userId === user.id ? reactions : null;
  const likedIds: ReadonlySet<string> = activeReactions?.liked ?? EMPTY_IDS;
  const savedIds: ReadonlySet<string> = activeReactions?.saved ?? EMPTY_IDS;
  const reactionsReady = activeReactions !== null;

  // Optimistic toggle: flip the UI immediately, persist in the background and
  // roll the change back if Supabase rejects it.
  async function toggleReaction(kind: ReactionKind, gameId: string) {
    if (!user) {
      openAuthModal(
        kind === "liked"
          ? "Sign in to like games and support creators."
          : "Sign in to save games for later.",
      );
      return;
    }

    if (!activeReactions) return;

    const pendingKey = `${kind}:${gameId}`;
    if (pending[pendingKey]) return;

    const currentSet =
      kind === "liked" ? activeReactions.liked : activeReactions.saved;
    const wasActive = currentSet.has(gameId);
    const delta = wasActive ? -1 : 1;
    const table = kind === "liked" ? "game_likes" : "saved_games";

    setReactionError(null);
    setPending((current) => ({ ...current, [pendingKey]: true }));
    setReactions((current) =>
      flipReaction(current, user.id, kind, gameId, !wasActive),
    );
    setGames((current) =>
      current.map((game) => applyCountDelta(game, kind, delta)),
    );

    const { error: requestError } = wasActive
      ? await supabase
          .from(table)
          .delete()
          .eq("user_id", user.id)
          .eq("game_id", gameId)
      : await supabase
          .from(table)
          .insert({ user_id: user.id, game_id: gameId });

    // 23505 = the row already existed (e.g. toggled in another tab): keep the
    // optimistic "active" state instead of rolling back.
    if (requestError && requestError.code !== "23505") {
      setReactions((current) =>
        flipReaction(current, user.id, kind, gameId, wasActive),
      );
      setGames((current) =>
        current.map((game) => applyCountDelta(game, kind, -delta)),
      );
      setReactionError(reactionErrorMessage(requestError));
    }

    setPending((current) => {
      const next = { ...current };
      delete next[pendingKey];
      return next;
    });
  }

  // Lock page scroll while the player modal is open.
  useEffect(() => {
    if (!activeGame) return;

    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    return () => {
      document.body.style.overflow = previous;
    };
  }, [activeGame]);

  // Close the player with Escape.
  useEffect(() => {
    if (!activeGame) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setActiveGame(null);
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeGame]);

  // "#" tokens filter by hashtag, everything else matches the title.
  const { filtered, hasFilters } = useMemo(() => {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    const hashTerms = terms
      .filter((term) => term.startsWith("#"))
      .map((term) => term.slice(1))
      .filter(Boolean);
    const textTerms = terms.filter((term) => !term.startsWith("#"));

    const matches = games.filter((game) => {
      const tags = game.hashtags.map((tag) => tag.replace(/^#/, "").toLowerCase());
      const title = game.title.toLowerCase();

      const textOk = textTerms.every(
        (term) => title.includes(term) || tags.some((tag) => tag.includes(term)),
      );
      const hashOk = hashTerms.every((term) => tags.includes(term));

      return textOk && hashOk;
    });

    return { filtered: matches, hasFilters: terms.length > 0 };
  }, [games, query]);

  // Most used hashtags across the feed, shown as one-click filters.
  const suggestedTags = useMemo(() => {
    const counts = new Map<string, number>();

    for (const game of games) {
      for (const rawTag of game.hashtags) {
        const tag = rawTag.replace(/^#/, "").toLowerCase();
        if (tag) counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }

    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([tag]) => tag);
  }, [games]);

  const toggleTag = (tag: string) => {
    const needle = `#${tag.toLowerCase()}`;
    setQuery((current) =>
      current.toLowerCase().includes(needle)
        ? current
        : `${current} ${needle}`.trim(),
    );
  };

  function openReport(game: FeedGame) {
    if (!user) {
      openAuthModal("Sign in to report a game.");
      return;
    }

    setReportGame(game);
  }

  function playNextGame() {
    if (!activeGame) return;

    const index = filtered.findIndex((game) => game.id === activeGame.id);
    const next =
      filtered.length > 1 ? filtered[(index + 1) % filtered.length] : null;

    setActiveGame(next);
  }

  return (
    <div className="flex flex-1 flex-col">
      <div className="mx-auto w-full max-w-7xl px-4 pt-8 sm:px-6 lg:px-8">
        <h1 className="text-2xl font-semibold tracking-tight text-white sm:text-3xl">
          Discover games
        </h1>
        <p className="mt-1 text-sm text-slate-400">
          One vertical feed of community-made browser games. Scroll, play, like
          and save your next obsession.
        </p>

        <div className="sticky top-16 z-40 -mx-4 mt-6 space-y-3 bg-background/85 px-4 py-3 backdrop-blur-xl sm:-mx-6 sm:px-6">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search games or filter by tag — try #arcade"
              aria-label="Search games"
              className="h-11 w-full rounded-xl border border-white/[0.08] bg-white/[0.04] pl-10 pr-10 text-sm text-white placeholder:text-slate-500 focus:border-accent/50 focus:outline-none focus:ring-2 focus:ring-accent/30"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="Clear search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>

          {suggestedTags.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-slate-500">
                <Info className="mr-1 inline h-3.5 w-3.5" />
                Trending tags:
              </span>
              {suggestedTags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => toggleTag(tag)}
                  className="rounded-full border border-white/[0.08] bg-white/[0.04] px-2.5 py-1 text-xs text-slate-300 transition-colors hover:border-accent/40 hover:bg-accent/10 hover:text-accent"
                >
                  #{tag}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <section className="mx-auto w-full max-w-xl flex-1 px-4 pb-16 pt-2 sm:px-6">
        {reactionError && (
          <div className="mx-auto mb-4 flex max-w-[440px] items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <p className="flex-1">{reactionError}</p>
            <button
              type="button"
              onClick={() => setReactionError(null)}
              aria-label="Dismiss"
              className="rounded p-0.5 text-rose-300/70 transition-colors hover:text-rose-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {loading ? (
          <FeedSkeleton />
        ) : error ? (
          <FeedError message={error} onRetry={retryFetch} />
        ) : filtered.length === 0 ? (
          <EmptyState hasFilters={hasFilters} onClear={() => setQuery("")} />
        ) : (
          <div className="flex flex-col items-center gap-6">
            {filtered.map((game, index) => {
              const liked = likedIds.has(game.id);
              const saved = savedIds.has(game.id);
              const likePending = Boolean(pending[`liked:${game.id}`]);
              const savePending = Boolean(pending[`saved:${game.id}`]);
              const previousSix = filtered.slice(
                Math.max(0, index - 5),
                index + 1,
              );
              const showAd = (index + 1) % 6 === 0;

              return (
                <Fragment key={game.id}>
                  <ShortsCard
                    game={game}
                    liked={liked}
                    saved={saved}
                    likeDisabled={Boolean(user) && (!reactionsReady || likePending)}
                    saveDisabled={Boolean(user) && (!reactionsReady || savePending)}
                    onPlay={() => setActiveGame(game)}
                    onLike={() => toggleReaction("liked", game.id)}
                    onSave={() => toggleReaction("saved", game.id)}
                    onTag={toggleTag}
                    onReport={() => openReport(game)}
                    onSeen={() => markSeen(game.id)}
                  />

                  {showAd && (
                    <FeedAdCard
                      gameIds={previousSix.map((item) => item.id)}
                    />
                  )}
                </Fragment>
              );
            })}
          </div>
        )}
      </section>

      {activeGame && (
        <GamePlayer
          key={activeGame.id}
          game={activeGame}
          userId={user?.id ?? null}
          onClose={() => setActiveGame(null)}
          onNext={playNextGame}
        />
      )}

      {reportGame && (
        <ReportModal
          key={reportGame.id}
          game={reportGame}
          user={user}
          onClose={() => setReportGame(null)}
        />
      )}
    </div>
  );
}

function feedGroupKey(gameIds: string[]): string {
  let hash = 0;

  for (const id of gameIds) {
    for (let index = 0; index < id.length; index += 1) {
      hash = (hash * 31 + id.charCodeAt(index)) | 0;
    }
  }

  return `feed-${gameIds.length}-${Math.abs(hash).toString(36)}`;
}

function FeedAdCard({ gameIds }: { gameIds: string[] }) {
  const loggedRef = useRef(false);

  useEffect(() => {
    if (loggedRef.current || gameIds.length === 0) return;

    loggedRef.current = true;

    async function recordAd() {
      await supabase.rpc("record_feed_ad_event", {
        p_group_key: feedGroupKey(gameIds),
        p_game_ids: gameIds,
      });
    }

    void recordAd();
  }, [gameIds]);

  return (
    <div className="relative mx-auto aspect-[9/16] w-full max-w-[440px] overflow-hidden rounded-3xl border border-accent/20 bg-gradient-to-b from-[#0b1424] via-[#0c1d17] to-[#060913] p-5 shadow-2xl">
      <div className="flex h-full flex-col items-center justify-center gap-4 text-center">
        <span className="rounded-full border border-accent/30 bg-accent/10 px-3 py-1 text-[11px] font-semibold uppercase tracking-widest text-accent">
          Ad
        </span>
        <div>
          <p className="text-xl font-semibold text-white">
            Every sixth card pays creators
          </p>
          <p className="mt-2 max-w-[280px] text-xs text-slate-400">
            This feed ad is shared across the six games you just played, weighted
            by active play time.
          </p>
        </div>
        <div className="rounded-xl border border-white/10 bg-black/30 px-4 py-2 text-[11px] text-slate-500">
          ForgeVyn · Play. Build. Earn.
        </div>
      </div>
    </div>
  );
}

function ShortsCard({
  game,
  liked,
  saved,
  likeDisabled,
  saveDisabled,
  onPlay,
  onLike,
  onSave,
  onTag,
  onReport,
  onSeen,
}: {
  game: FeedGame;
  liked: boolean;
  saved: boolean;
  likeDisabled: boolean;
  saveDisabled: boolean;
  onPlay: () => void;
  onLike: () => void;
  onSave: () => void;
  onTag: (tag: string) => void;
  onReport: () => void;
  onSeen: () => void;
}) {
  const cardRef = useRef<HTMLElement | null>(null);
  const seenOnceRef = useRef(false);

  // A card counts as seen once it is mostly visible. This feeds anti-repeat
  // ordering on the next load without reordering cards under the user's finger.
  useEffect(() => {
    const node = cardRef.current;
    if (!node || seenOnceRef.current) return;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (
            entry.isIntersecting &&
            entry.intersectionRatio >= 0.6 &&
            !seenOnceRef.current
          ) {
            seenOnceRef.current = true;
            onSeen();
            observer.disconnect();
          }
        }
      },
      { threshold: [0.6] },
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [onSeen]);

  return (
    <article
      ref={cardRef}
      className="relative mx-auto aspect-[9/16] w-full max-w-[440px] overflow-hidden rounded-3xl border border-white/[0.08] bg-[#0b1424] shadow-2xl transition-colors hover:border-accent/30"
    >
      <div
        className="absolute inset-0"
        style={thumbnailStyle(game)}
        role="img"
        aria-label={game.thumbnail_url ? game.title : undefined}
      >
        {!game.thumbnail_url && (
          <span className="absolute inset-0 flex items-center justify-center text-slate-600">
            <Gamepad2 className="h-12 w-12" />
          </span>
        )}
      </div>

      <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/25 to-black/10" />

      <button
        type="button"
        onClick={onReport}
        aria-label={`Report ${game.title}`}
        title="Report this game"
        className="absolute right-3 top-3 z-10 flex items-center gap-1.5 rounded-full border border-white/15 bg-black/45 px-3 py-1.5 text-[11px] font-medium text-white/90 backdrop-blur-md transition-colors hover:border-rose-400/40 hover:bg-rose-500/20 hover:text-rose-200"
      >
        <Flag className="h-3.5 w-3.5" />
        Report
      </button>

      <button
        type="button"
        onClick={onPlay}
        aria-label={`Play ${game.title}`}
        className="absolute left-1/2 top-[34%] flex h-16 w-16 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-accent/90 text-[#04120a] shadow-[0_0_40px_-5px_rgba(34,197,94,0.8)] transition-transform hover:scale-105"
      >
        <Play className="h-6 w-6 fill-current" />
      </button>

      <div className="absolute bottom-5 right-3 z-10 flex flex-col items-center gap-4">
        <ReactionButton
          active={liked}
          tone="rose"
          icon={<Heart className={`h-5 w-5 ${liked ? "fill-current" : ""}`} />}
          count={game.likes_count}
          label={liked ? "Unlike" : "Like"}
          disabled={likeDisabled}
          onClick={onLike}
        />
        <ReactionButton
          active={saved}
          tone="accent"
          icon={
            <Bookmark className={`h-5 w-5 ${saved ? "fill-current" : ""}`} />
          }
          count={game.saves_count}
          label={saved ? "Remove from saved" : "Save"}
          disabled={saveDisabled}
          onClick={onSave}
        />
      </div>

      <div className="absolute inset-x-0 bottom-0 space-y-2.5 p-5 pr-20">
        <h3 className="text-lg font-semibold text-white drop-shadow">
          {game.title}
        </h3>
        <div className="flex items-center gap-2">
          <Link
            href={`/profile/${game.creator_username ?? "unknown"}`}
            className="text-xs text-accent hover:underline"
          >
            @{game.creator_username ?? "unknown"}
          </Link>
          {game.creator_id && (
            <ClickButton targetId={game.creator_id} compact />
          )}
        </div>

        {game.hashtags.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {game.hashtags.slice(0, 4).map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={() => onTag(tag)}
                className="rounded-full bg-white/10 px-2 py-0.5 text-[11px] text-slate-200 backdrop-blur transition-colors hover:bg-accent/20 hover:text-accent"
              >
                #{tag}
              </button>
            ))}
          </div>
        )}
      </div>
    </article>
  );
}

function ReactionButton({
  active,
  tone,
  icon,
  count,
  label,
  disabled,
  onClick,
}: {
  active: boolean;
  tone: "rose" | "accent";
  icon: React.ReactNode;
  count: number;
  label: string;
  disabled: boolean;
  onClick: () => void;
}) {
  const activeClasses =
    tone === "rose"
      ? "border-rose-400/50 bg-rose-500/25 text-rose-400"
      : "border-accent/50 bg-accent/20 text-accent";

  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      aria-label={label}
      title={label}
      disabled={disabled}
      className="flex flex-col items-center gap-1.5 transition-transform hover:scale-105 disabled:cursor-wait disabled:hover:scale-100"
    >
      <span
        className={`flex h-11 w-11 items-center justify-center rounded-full border backdrop-blur-md transition-colors ${
          active ? activeClasses : "border-white/15 bg-black/45 text-white"
        }`}
      >
        {icon}
      </span>
      <span className="text-[11px] font-semibold text-white/90 drop-shadow">
        {formatCount(count)}
      </span>
    </button>
  );
}

type AdRequest = {
  kind: "revive" | "reward";
  rewardType?: string;
};

type GameSignal = {
  type: "GAME_OVER" | "PLAY_TIME_PING";
  seconds?: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function GamePlayer({
  game,
  userId,
  onClose,
  onNext,
}: {
  game: FeedGame;
  userId: string | null;
  onClose: () => void;
  onNext: () => void;
}) {
  const code = game.game_code.trim();
  const isUrl = /^(https?:)?\/\//i.test(code);

  const [frameKey, setFrameKey] = useState(0);
  const [frameError, setFrameError] = useState<string | null>(null);
  const [adRequest, setAdRequest] = useState<AdRequest | null>(null);
  const [signal, setSignal] = useState<GameSignal | null>(null);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const loadedRef = useRef(false);
  const loggedRef = useRef<Set<string>>(new Set());
  const logCountRef = useRef(0);
  const playSessionRef = useRef<string>(crypto.randomUUID());
  const playSecondsRef = useRef(0);

  function reloadFrame() {
    setFrameError(null);
    setAdRequest(null);
    setSignal(null);
    loadedRef.current = false;
    loggedRef.current.clear();
    logCountRef.current = 0;
    playSessionRef.current = crypto.randomUUID();
    playSecondsRef.current = 0;
    setFrameKey((key) => key + 1);
  }

  // A cross-origin iframe will never tell us that its game is stuck, so use a
  // generous load timeout as the fallback for URL games.
  useEffect(() => {
    if (!code || frameError) return;

    const timer = window.setTimeout(() => {
      if (loadedRef.current) return;

      const message = "Game did not finish loading.";
      void logGameCrash({ gameId: game.id, userId, message });
      setFrameError(message);
    }, 20000);

    return () => window.clearTimeout(timer);
  }, [code, frameError, frameKey, game.id, userId]);

  // Only messages from this exact iframe with the documented source/type are
  // accepted. No game code is ever executed by the host page.
  useEffect(() => {
    if (!iframeRef.current) return;

    function onMessage(event: MessageEvent) {
      if (event.source !== iframeRef.current?.contentWindow) return;

      const data = event.data as {
        source?: unknown;
        type?: unknown;
        message?: unknown;
        stack?: unknown;
        detail?: unknown;
      } | null;

      if (!data || data.source !== "forgevyn-game") return;

      if (data.type === "crash") {
        if (logCountRef.current >= 5) return;

        const message =
          typeof data.message === "string" && data.message.trim()
            ? data.message
            : "Game runtime error";
        const stack = typeof data.stack === "string" ? data.stack : null;
        const signature = `${message}\n${stack ?? ""}`;

        if (loggedRef.current.has(signature)) return;
        loggedRef.current.add(signature);
        logCountRef.current += 1;

        void logGameCrash({ gameId: game.id, userId, message, stack });
        setFrameError(message);
        return;
      }

      if (data.type === "REQUEST_AD") {
        const detail = isRecord(data.detail) ? data.detail : {};
        const kind = detail.kind === "revive" ? "revive" : "reward";
        const rewardType =
          typeof detail.rewardType === "string"
            ? detail.rewardType.slice(0, 60)
            : undefined;

        setAdRequest({ kind, rewardType });
        return;
      }

      if (data.type === "GAME_OVER" || data.type === "PLAY_TIME_PING") {
        const detail = isRecord(data.detail) ? data.detail : {};
        const seconds =
          typeof detail.seconds === "number" && Number.isFinite(detail.seconds)
            ? Math.max(0, Math.floor(detail.seconds))
            : undefined;

        if (seconds !== undefined) {
          playSecondsRef.current = Math.max(playSecondsRef.current, seconds);
        }

        void supabase.rpc("record_game_play", {
          p_game_id: game.id,
          p_session_id: playSessionRef.current,
          p_active_seconds: playSecondsRef.current,
        });

        setSignal({ type: data.type, seconds });
      }
    }

    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [game.id, frameKey, userId]);

  function grantAdReward() {
    if (!adRequest) return;

    void supabase.rpc("record_ad_hook_event", {
      p_game_id: game.id,
      p_kind: adRequest.kind,
    });

    iframeRef.current?.contentWindow?.postMessage(
      {
        source: "forgevyn-host",
        type: "REWARD_GRANTED",
        detail: {
          granted: true,
          kind: adRequest.kind,
          rewardType: adRequest.rewardType ?? null,
        },
      },
      "*",
    );

    setAdRequest(null);
  }

  function reportLoadFailure() {
    const message = "Game failed to load.";
    void logGameCrash({ gameId: game.id, userId, message });
    setFrameError(message);
  }

  return (
    <div
      className="fixed inset-0 z-[100] flex flex-col bg-black/85 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`Playing ${game.title}`}
    >
      <div
        className="flex items-center justify-between gap-4 border-b border-white/10 px-4 py-3 sm:px-6"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="min-w-0">
          <h2 className="truncate text-base font-semibold text-white">{game.title}</h2>
          <p className="text-xs text-slate-400">@{game.creator_username ?? "unknown"}</p>
        </div>

        <div className="flex shrink-0 items-center gap-3 text-xs text-slate-300">
          <button
            type="button"
            onClick={() => setCommentsOpen((value) => !value)}
            aria-pressed={commentsOpen}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-2.5 text-slate-200 transition-colors hover:border-white/20 hover:text-white"
          >
            <MessageSquare className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Comments</span>
          </button>

          {signal && (
            <span className="hidden rounded-full border border-accent/30 bg-accent/10 px-2.5 py-1 text-accent sm:inline-flex">
              {signal.type === "GAME_OVER"
                ? "Game over"
                : `Played ${Math.floor((signal.seconds ?? 0) / 60)}m ${(signal.seconds ?? 0) % 60}s`}
            </span>
          )}
          <span className="hidden items-center gap-1.5 sm:flex">
            <Heart className="h-3.5 w-3.5 text-rose-400" />
            {formatCount(game.likes_count)}
          </span>
          <span className="hidden items-center gap-1.5 sm:flex">
            <Bookmark className="h-3.5 w-3.5 text-accent" />
            {formatCount(game.saves_count)}
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close player"
            className="rounded-lg p-2 text-slate-300 transition-colors hover:bg-white/10 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </div>

      <div className="relative flex flex-1 items-center justify-center p-4">
        <div
          className="relative overflow-hidden rounded-2xl border border-white/10 bg-black shadow-2xl"
          style={{
            width: "min(94vw, calc(80dvh * 9 / 16))",
            aspectRatio: "9 / 16",
          }}
          onClick={(event) => event.stopPropagation()}
        >
          <GameErrorBoundary
            key={game.id}
            gameId={game.id}
            userId={userId}
            onReload={reloadFrame}
            onNext={onNext}
          >
            {frameError ? (
              <GameCrashFallback onReload={reloadFrame} onNext={onNext} />
            ) : code ? (
              <>
                <iframe
                  ref={iframeRef}
                  key={`${game.id}-${frameKey}`}
                  src={isUrl ? code : undefined}
                  srcDoc={
                    isUrl
                      ? undefined
                      : injectHostBridge(injectCrashBridge(code))
                  }
                  title={game.title}
                  className="h-full w-full border-0 bg-black"
                  sandbox="allow-scripts"
                  onLoad={() => {
                    loadedRef.current = true;
                    void supabase.rpc("record_game_play", {
                      p_game_id: game.id,
                      p_session_id: playSessionRef.current,
                      p_active_seconds: 0,
                    });
                  }}
                  onError={reportLoadFailure}
                />

                {adRequest && (
                  <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-4 bg-black/85 p-6 text-center backdrop-blur-sm">
                    <span className="flex h-14 w-14 items-center justify-center rounded-2xl border border-accent/30 bg-accent/10 text-accent">
                      <Play className="h-6 w-6 fill-current" />
                    </span>
                    <div>
                      <h3 className="text-lg font-semibold text-white">
                        Ad break requested
                      </h3>
                      <p className="mt-1 max-w-xs text-sm text-slate-400">
                        {adRequest.kind === "revive"
                          ? "Watch an ad to revive your run."
                          : `Watch an ad to earn your ${adRequest.rewardType ?? "reward"}.`}
                      </p>
                    </div>
                    <div className="flex flex-wrap justify-center gap-2">
                      <button
                        type="button"
                        onClick={grantAdReward}
                        className="flex items-center gap-2 rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-[#04120a] transition hover:brightness-110"
                      >
                        <Play className="h-4 w-4 fill-current" />
                        Grant reward
                      </button>
                      <button
                        type="button"
                        onClick={() => setAdRequest(null)}
                        className="rounded-xl border border-white/10 bg-white/5 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-white/10"
                      >
                        Not now
                      </button>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="flex h-full w-full flex-col items-center justify-center gap-3 text-slate-400">
                <Gamepad2 className="h-10 w-10" />
                <p className="text-sm">This game has no playable build yet.</p>
              </div>
            )}
          </GameErrorBoundary>
        </div>

        {commentsOpen && (
          <div
            className="absolute bottom-4 right-0 top-4 z-20 w-full max-w-sm border-l border-white/10 bg-[#0b1220] shadow-2xl sm:right-4 sm:rounded-2xl sm:border"
            onClick={(event) => event.stopPropagation()}
          >
            <GameComments gameId={game.id} onClose={() => setCommentsOpen(false)} />
          </div>
        )}
      </div>
    </div>
  );
}

function ReportModal({
  game,
  user,
  onClose,
}: {
  game: FeedGame;
  user: User | null;
  onClose: () => void;
}) {
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [details, setDetails] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Lock page scroll and close on Escape while the report sheet is open.
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };

    window.addEventListener("keydown", onKeyDown);

    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!reason || submitting) return;

    if (!user) {
      setError("Please sign in to send a report.");
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const { error: insertError } = await supabase
        .from("game_reports")
        .insert({
          game_id: game.id,
          reporter_id: user.id,
          reason,
          details: details.trim(),
        });

      if (insertError) {
        setError(reportErrorMessage(insertError));
        return;
      }

      setSent(true);
    } catch {
      setError("Couldn't send the report just now. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-[110] flex items-end justify-center bg-black/80 backdrop-blur-sm sm:items-center sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="report-title"
    >
      <div
        className="max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-t-3xl border border-white/10 bg-[#0b1424] p-5 shadow-2xl sm:rounded-3xl sm:p-6"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 id="report-title" className="text-lg font-semibold text-white">
              Report game
            </h2>
            <p className="mt-1 truncate text-sm text-slate-400">{game.title}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close report form"
            className="rounded-lg p-2 text-slate-400 transition-colors hover:bg-white/10 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {sent ? (
          <div className="py-10 text-center">
            <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-accent/30 bg-accent/10 text-accent">
              <CheckCircle2 className="h-7 w-7" />
            </span>
            <h3 className="mt-4 text-lg font-semibold text-white">Report sent</h3>
            <p className="mx-auto mt-1 max-w-xs text-sm text-slate-400">
              Thanks — our moderators will review this game.
            </p>
            <button
              type="button"
              onClick={onClose}
              className="mt-6 flex h-11 w-full items-center justify-center rounded-xl bg-accent text-sm font-semibold text-[#04120a] transition hover:brightness-110"
            >
              Done
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-5 space-y-5">
            <fieldset>
              <legend className="text-xs font-medium text-slate-400">
                What&apos;s wrong?
              </legend>
              <div className="mt-2 space-y-2">
                {REPORT_REASONS.map((option) => (
                  <label
                    key={option.value}
                    className={`flex cursor-pointer gap-3 rounded-xl border p-3.5 transition-colors ${
                      reason === option.value
                        ? "border-accent/60 bg-accent/10"
                        : "border-white/[0.08] bg-white/[0.03] hover:border-white/20"
                    }`}
                  >
                    <input
                      type="radio"
                      name="report-reason"
                      value={option.value}
                      checked={reason === option.value}
                      onChange={() => setReason(option.value)}
                      className="mt-0.5 h-4 w-4 shrink-0 accent-[#22c55e]"
                    />
                    <span>
                      <span className="block text-sm font-medium text-white">
                        {option.label}
                      </span>
                      <span className="mt-0.5 block text-xs text-slate-400">
                        {option.hint}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>

            <label className="block">
              <span className="flex items-center justify-between text-xs font-medium text-slate-400">
                <span>Details (optional)</span>
                <span>{details.length}/1000</span>
              </span>
              <textarea
                value={details}
                onChange={(event) => setDetails(event.target.value)}
                maxLength={1000}
                rows={3}
                placeholder="What happened? Include steps if it helps."
                className="mt-1.5 w-full resize-none rounded-xl border border-white/[0.08] bg-black/30 px-4 py-3 text-sm text-white placeholder:text-slate-600 focus:border-accent/50 focus:outline-none focus:ring-2 focus:ring-accent/30"
              />
            </label>

            {error && (
              <div className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <p>{error}</p>
              </div>
            )}

            <button
              type="submit"
              disabled={!reason || submitting}
              className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-accent text-sm font-semibold text-[#04120a] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:brightness-100"
            >
              {submitting ? (
                <>
                  <Loader className="h-4 w-4 animate-spin" />
                  Sending…
                </>
              ) : (
                <>
                  <Flag className="h-4 w-4" />
                  Send report
                </>
              )}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}

function FeedSkeleton() {
  return (
    <div className="flex flex-col items-center gap-6">
      {Array.from({ length: 2 }, (_, index) => (
        <div
          key={index}
          className="mx-auto aspect-[9/16] w-full max-w-[440px] animate-pulse rounded-3xl border border-white/[0.04] bg-white/[0.04]"
        />
      ))}
    </div>
  );
}

function FeedError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-2xl border border-rose-500/20 bg-rose-500/5 py-16 text-center">
      <p className="text-sm text-rose-300">Couldn&apos;t load the feed: {message}</p>
      <button
        type="button"
        onClick={onRetry}
        className="flex items-center gap-2 rounded-lg border border-white/10 bg-white/5 px-4 py-2 text-sm text-white transition-colors hover:bg-white/10"
      >
        <RotateCcw className="h-4 w-4" />
        Try again
      </button>
    </div>
  );
}

function EmptyState({
  hasFilters,
  onClear,
}: {
  hasFilters: boolean;
  onClear: () => void;
}) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-white/10 py-20 text-center">
      <Gamepad2 className="h-10 w-10 text-slate-500" />
      <h3 className="font-semibold text-white">No games found</h3>
      <p className="max-w-sm text-sm text-slate-400">
        {hasFilters
          ? "Nothing matches that search. Try a different title or hashtag."
          : "No published games yet — be the first to build one in Studio."}
      </p>
      {hasFilters && (
        <button
          type="button"
          onClick={onClear}
          className="mt-1 rounded-lg border border-white/10 bg-white/5 px-4 py-2 text-sm text-white transition-colors hover:bg-white/10"
        >
          Clear filters
        </button>
      )}
    </div>
  );
}
