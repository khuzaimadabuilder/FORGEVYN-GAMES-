"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
  type TouchEvent as ReactTouchEvent,
} from "react";
import {
  AlertTriangle,
  Bookmark,
  CheckCircle2,
  Copy,
  EyeOff,
  Flag,
  Gamepad2,
  Heart,
  Loader,
  MessageSquare,
  MoreHorizontal,
  Play,
  RefreshCw,
  RotateCcw,
  Share2,
  Trophy,
  UserRound,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import type { User } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase/client";
import { useAuth } from "@/components/auth-modal";
import { useToast } from "@/components/toast";
import {
  GameCrashFallback,
  GameErrorBoundary,
} from "@/components/game-error-boundary";
import { injectCrashBridge, logGameCrash } from "@/lib/game-crash";
import { injectHostBridge } from "@/lib/game-host-bridge";
import {
  clearLocalGameSaves,
  deleteLocalGameSave,
  loadLocalGameSaves,
  mergeLocalGameSaves,
  saveLocalGameSaves,
  writeLocalGameSave,
} from "@/lib/game-saves";
import { GameComments } from "@/components/game-comments";
import { GameLeaderboard } from "@/components/game-leaderboard";
import { ClickButton } from "@/components/click-button";
import { ShareGameSheet } from "@/components/share-game-sheet";
import {
  FORGEVYN_REPORT_REASONS,
  type ForgeVynReportReason,
} from "@/lib/mcp/spec";
import {
  loadFeed,
  recordFeedViews,
  requestFypPick,
  trackFeedEvent,
  type FeedEventType,
  type FypServerSelectRequest,
} from "@/lib/feed/client";
import {
  FypSelector,
  formatFypDebug,
  logFypDecision,
  type FeedCandidate,
  type FypReason,
  type ViewerInteraction,
} from "@/lib/feed/fyp";
import { saveLocalSeen } from "@/lib/feed/history";
import { getFeedSessionId } from "@/lib/feed/signals";
import { VignetteAdCard } from "@/components/vignette-ad-card";
import { VIGNETTE_GAMES_PER_AD } from "@/lib/ads/config";

type FeedCard =
  | { kind: "game"; game: FeedGame }
  | { kind: "ad"; id: string; groupGameIds: string[] };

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

/** Read a saved level/unlock value without assuming a specific game's key names. */
function readBestLevel(saves: Record<string, string>): number {
  let best = 0;

  for (const [key, value] of Object.entries(saves)) {
    if (!/level|unlock|sector|stage/i.test(key)) continue;

    if (/^[{[]/.test(value)) {
      try {
        const parsed: unknown = JSON.parse(value);
        if (parsed && typeof parsed === "object") {
          const unlocked = (parsed as { unlocked?: unknown }).unlocked;
          if (typeof unlocked === "number" && Number.isFinite(unlocked)) {
            best = Math.max(best, Math.floor(unlocked));
          }
        }
      } catch {
        // Ignore malformed progress JSON.
      }
      continue;
    }

    const numeric = Number(value);
    if (Number.isFinite(numeric)) best = Math.max(best, Math.floor(numeric));
  }

  return Math.min(100000, Math.max(0, best));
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
  const { showToast } = useToast();
  const userId = user?.id ?? null;

  const [cards, setCards] = useState<FeedCard[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeGame, setActiveGame] = useState<FeedGame | null>(null);
  const [reportGame, setReportGame] = useState<FeedGame | null>(null);
  const [commentsGame, setCommentsGame] = useState<FeedGame | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [pullDistance, setPullDistance] = useState(0);
  /** Live drag offset and the slide-in neighbour for TikTok-style physics. */
  const [dragY, setDragY] = useState(0);
  const [animating, setAnimating] = useState(false);
  const [sliding, setSliding] = useState<{
    direction: 1 | -1;
    card: FeedCard;
  } | null>(null);
  const [fypDebug, setFypDebug] = useState("");
  const [showFypDebug, setShowFypDebug] = useState(false);

  const [reactions, setReactions] = useState<ReactionSets | null>(null);
  const [pending, setPending] = useState<Record<string, boolean>>({});

  const router = useRouter();
  /** Single 9:16 stage: only one card is ever mounted inside it. */
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [cardSize, setCardSize] = useState({ width: 0, height: 0 });
  const [activeIndex, setActiveIndex] = useState(0);

  const seenRef = useRef<Set<string>>(new Set());
  const pendingViewsRef = useRef<Set<string>>(new Set());
  const viewTimerRef = useRef<number | null>(null);

  /** History of selected feed cards (games + every-6th ad); index is rendered. */
  const cardsRef = useRef<FeedCard[]>([]);
  /** Every eligible game for this feed load; the selector picks one slot at a time. */
  const poolRef = useRef<FeedGame[]>([]);
  const selectorRef = useRef<FypSelector | null>(null);
  const lastDecisionRef = useRef<{ gameId: string; reason: FypReason } | null>(null);
  const activeIndexRef = useRef(0);
  const navLockRef = useRef(false);
  const dragRef = useRef({
    active: false,
    startY: 0,
    lastY: 0,
    lastAt: 0,
    velocity: 0,
    direction: 0 as 0 | 1 | -1,
  });
  const slideTimerRef = useRef<number | null>(null);
  const stageHeightRef = useRef(0);
  const refreshFeedRef = useRef<() => void>(() => {});
  const refreshSeedRef = useRef<string>("");
  const refreshCountRef = useRef(0);
  const sessionIdRef = useRef<string>("");
  const sessionSeenRef = useRef<Set<string>>(new Set());
  const sessionInteractionsRef = useRef<ViewerInteraction[]>([]);
  const refreshingRef = useRef(false);
  const pullRef = useRef(0);

  useEffect(() => {
    cardsRef.current = cards;
  }, [cards]);

  useEffect(() => {
    queueMicrotask(() => {
      setShowFypDebug(
        process.env.NODE_ENV === "development" ||
          new URLSearchParams(window.location.search).has("fypDebug"),
      );
    });
  }, []);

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

  // Record an impression exactly once per game id. Keeps local + server
  // history in sync so the next selection never reuses a seen game as unseen.
  const markSeen = useCallback(
    (gameId: string) => {
      sessionSeenRef.current.add(gameId);
      selectorRef.current?.markSeen(gameId);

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

  // ── FYP slot helpers ──────────────────────────────────────────────────────
  // A single card is mounted at a time. Every advance asks the selector for a
  // fresh slot; seen games keep the feed unending once the unseen pool empties.

  const appendNext = useCallback(
    (force?: { gameId: string; reason: FypReason; score?: number }) => {
      const selector = selectorRef.current;
      if (!selector) return null;

      const decision = selector.next(force);
      if (!decision) return null;

      const game = poolRef.current.find((item) => item.id === decision.gameId);
      if (!game) return null;

      const nextCards: FeedCard[] = [
        ...cardsRef.current,
        { kind: "game", game },
      ];

      // Every 6 game cards, append one 9:16 Vignette ad card as the 7th slot.
      const gameCards = nextCards.filter(
        (card): card is Extract<FeedCard, { kind: "game" }> =>
          card.kind === "game",
      );
      if (gameCards.length % VIGNETTE_GAMES_PER_AD === 0) {
        const groupGameIds = gameCards
          .slice(-VIGNETTE_GAMES_PER_AD)
          .map((card) => card.game.id);
        nextCards.push({
          kind: "ad",
          id: `vignette-${gameCards.length / VIGNETTE_GAMES_PER_AD}-${game.id}`,
          groupGameIds,
        });
      }

      cardsRef.current = nextCards;
      setCards(cardsRef.current);
      lastDecisionRef.current = {
        gameId: decision.gameId,
        reason: decision.reason,
      };

      const debug = selector.debug();
      logFypDecision(decision, debug);
      setFypDebug(formatFypDebug(debug));
      return decision;
    },
    [],
  );

  const lockNavigation = useCallback(() => {
    if (navLockRef.current) return false;
    navLockRef.current = true;
    window.setTimeout(() => {
      navLockRef.current = false;
    }, 280);
    return true;
  }, []);

  const setPullValue = useCallback((value: number) => {
    pullRef.current = value;
    setPullDistance(value);
  }, []);

  const clearSlideTimer = useCallback(() => {
    if (slideTimerRef.current !== null) {
      window.clearTimeout(slideTimerRef.current);
      slideTimerRef.current = null;
    }
  }, []);

  /** Mount the neighbouring card directly below/above the active one. */
  const prepareNeighbor = useCallback(
    (direction: 1 | -1) => {
      const index = activeIndexRef.current;

      if (direction === 1) {
        if (cardsRef.current.length <= index + 1) {
          if (!appendNext()) return null;
        }
        const next = cardsRef.current[index + 1];
        if (next) setSliding({ direction, card: next });
        return next;
      }

      const previous = cardsRef.current[index - 1];
      if (!previous) return null;
      setSliding({ direction, card: previous });
      return previous;
    },
    [appendNext],
  );

  /** Animate the track to the neighbour, commit after the transition ends. */
  const commitSlide = useCallback(
    (direction: 1 | -1) => {
      const height = stageHeightRef.current;
      const fromIndex = activeIndexRef.current;
      const targetIndex = fromIndex + direction;

      setAnimating(true);
      setDragY(direction === 1 ? -height : height);

      clearSlideTimer();
      slideTimerRef.current = window.setTimeout(() => {
        // The old iframe stays mounted until here: no cut or flicker.
        if (direction === 1) {
          const outgoing = cardsRef.current[fromIndex];
          if (outgoing?.kind === "game") markSeen(outgoing.game.id);
        }

        activeIndexRef.current = targetIndex;
        setActiveIndex(targetIndex);
        setAnimating(false);
        setSliding(null);
        setDragY(0);
        slideTimerRef.current = null;
      }, 260);
    },
    [clearSlideTimer, markSeen],
  );

  const cancelSlide = useCallback(() => {
    clearSlideTimer();
    setAnimating(true);
    setDragY(0);
    slideTimerRef.current = window.setTimeout(() => {
      setAnimating(false);
      setSliding(null);
      slideTimerRef.current = null;
    }, 260);
  }, [clearSlideTimer]);

  const slideTo = useCallback(
    (direction: 1 | -1) => {
      if (!lockNavigation() || refreshingRef.current || sliding) return;
      if (activeGame || reportGame || commentsGame) return;
      if (direction === -1 && activeIndexRef.current === 0) return;

      if (!prepareNeighbor(direction)) return;
      commitSlide(direction);
    },
    [activeGame, commentsGame, commitSlide, lockNavigation, prepareNeighbor, reportGame, sliding],
  );

  const startDrag = useCallback(
    (clientY: number) => {
      if (refreshingRef.current || sliding) return;
      if (activeGame || reportGame || commentsGame) return;

      dragRef.current = {
        active: true,
        startY: clientY,
        lastY: clientY,
        lastAt: performance.now(),
        velocity: 0,
        direction: 0,
      };
      setAnimating(false);
    },
    [activeGame, commentsGame, reportGame, sliding],
  );

  const moveDrag = useCallback(
    (clientY: number, cancelable: boolean) => {
      const drag = dragRef.current;
      if (!drag.active) return;

      const now = performance.now();
      const elapsed = Math.max(1, now - drag.lastAt);
      drag.velocity = (clientY - drag.lastY) / elapsed;
      drag.lastY = clientY;
      drag.lastAt = now;

      const delta = clientY - drag.startY;
      if (Math.abs(delta) < 6) return;

      const direction: 1 | -1 = delta < 0 ? 1 : -1;

      // Downward pull on the very first card is refresh, not navigation.
      if (direction === -1 && activeIndexRef.current === 0) {
        drag.direction = 0;
        // `cancelable` is handled by the native touch/pointer listeners.
        void cancelable;
        setPullValue(Math.min(124, Math.pow(delta, 0.86) * 1.05));
        return;
      }

      if (drag.direction === 0) {
        drag.direction = direction;
        prepareNeighbor(direction);
      }

      const limit = stageHeightRef.current * 1.2;
      setDragY(Math.max(-limit, Math.min(limit, delta)));
    },
    [prepareNeighbor, setPullValue],
  );

  const endDrag = useCallback(
    (clientY: number) => {
      const drag = dragRef.current;
      if (!drag.active) return;

      const delta = clientY - drag.startY;
      drag.active = false;

      if (
        drag.direction === 0 &&
        activeIndexRef.current === 0 &&
        pullRef.current >= 72
      ) {
        setPullValue(0);
        refreshFeedRef.current();
        return;
      }

      setPullValue(0);
      if (drag.direction === 0) return;

      const threshold = stageHeightRef.current * 0.22;
      const flick =
        drag.direction === 1 ? drag.velocity < -0.45 : drag.velocity > 0.45;

      if (Math.abs(delta) >= threshold || flick) {
        commitSlide(drag.direction);
      } else {
        cancelSlide();
      }
    },
    [cancelSlide, commitSlide, setPullValue],
  );

  // FYP bootstrap: fetch candidates + signals, ask the server-side selector
  // for slot #1 (with the viewer's seen ids), then continue locally per scroll.
  const load = useCallback(
    async (options?: { refresh?: boolean }) => {
      const refresh = Boolean(options?.refresh);

      if (!refresh) {
        setLoading(true);
        setError(null);
      }

      if (!refreshSeedRef.current) {
        refreshSeedRef.current =
          typeof crypto !== "undefined" && "randomUUID" in crypto
            ? crypto.randomUUID()
            : `seed-${Date.now().toString(36)}`;
      }

      if (!sessionIdRef.current) {
        sessionIdRef.current = getFeedSessionId();
      }

      const seed = refresh
        ? `${refreshSeedRef.current}:${++refreshCountRef.current}`
        : refreshSeedRef.current;

      const sessionSeenIds = new Set<string>(sessionSeenRef.current);

      try {
        const result = await loadFeed(userId, {
          refreshSeed: seed,
          sessionId: sessionIdRef.current,
          sessionSeenIds: [...sessionSeenIds],
          sessionInteractions: [...sessionInteractionsRef.current],
          source: refresh ? "refresh" : "initial",
        });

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
        poolRef.current = result.candidates;
        const previousQueue = cardsRef.current;
        cardsRef.current = [];
        // Do NOT clear `cards` here: on refresh the current card stays mounted
        // until the freshly selected one is ready (no "No games yet" flash).
        selectorRef.current = null;
        lastDecisionRef.current = null;

        const selectorOptions = {
          candidates: result.candidates,
          viewer: result.viewer,
          seenAt: result.seenAt,
          sessionSeenIds,
          seed,
          now: Date.now(),
          discoveryEvery: 3,
        };

        // Pass identity + persistent/session seen ids to the server selector.
        const serverRequest: FypServerSelectRequest = {
          userId,
          // Trim large HTML payloads; the selector only needs scoring fields.
          candidates: result.candidates.map((game) => ({
            ...game,
            game_code: game.game_code.slice(0, 2000),
            description: game.description.slice(0, 2000),
          })),
          seenGameIds: [...result.seenIds],
          sessionSeenIds: [...sessionSeenIds],
          seenAt: Object.fromEntries(result.seenAt),
          viewer: {
            likedIds: [...result.viewer.likedIds],
            savedIds: [...result.viewer.savedIds],
            highPlay: result.viewer.highPlay,
            interactions: result.viewer.interactions,
            sessionInteractions: result.viewer.sessionInteractions ?? [],
            hiddenGameIds: [...result.viewer.hiddenGameIds],
            hiddenCreatorIds: [...result.viewer.hiddenCreatorIds],
            country: result.viewer.country,
            locale: result.viewer.locale,
          },
          seed,
          step: 0,
          discoveryEvery: 3,
        };

        const serverPick = await requestFypPick(serverRequest);
        const force = serverPick?.decision
          ? {
              gameId: serverPick.decision.gameId,
              reason: serverPick.decision.reason,
              score: serverPick.decision.score,
            }
          : undefined;

        // The server pick is applied through `force` below. Starting the local
        // selector at step 0 avoids counting that pick twice.
        selectorRef.current = new FypSelector(selectorOptions);

        if (serverPick) {
          setFypDebug(formatFypDebug(serverPick.debug));
        }

        const params = new URLSearchParams(window.location.search);

        // Deep links (Search / MCP feedUrl) open the requested card first.
        const linkedId = params.get("game") ?? params.get("start");
        const linked = linkedId
          ? result.candidates.find((game) => game.id === linkedId)
          : null;

        if (linked && !refresh) {
          selectorRef.current.remove(linked.id);
          selectorRef.current.markSeen(linked.id);
          cardsRef.current = [{ kind: "game", game: linked }];
          setCards(cardsRef.current);
        } else {
          appendNext(force);
        }

        // If reselection failed, keep showing the previous queue rather than
        // blanking the stage.
        if (cardsRef.current.length === 0 && previousQueue.length > 0) {
          cardsRef.current = previousQueue;
        }

        activeIndexRef.current = 0;
        setActiveIndex(0);

        if (refresh) {
          sessionSeenRef.current = new Set();
          sessionInteractionsRef.current = [];
        }
      } catch (loadError) {
        if (!refresh) {
          setError(
            loadError instanceof Error
              ? loadError.message
              : "Could not load the feed.",
          );
        }
      } finally {
        if (!refresh) setLoading(false);
      }
    },
    [appendNext, userId],
  );

  const refreshFeed = useCallback(async () => {
    if (refreshingRef.current) return;

    refreshingRef.current = true;
    clearSlideTimer();
    setSliding(null);
    setAnimating(false);
    setDragY(0);
    setRefreshing(true);
    flushViews();

    try {
      await load({ refresh: true });
    } finally {
      refreshingRef.current = false;
      setRefreshing(false);
      pullRef.current = 0;
      setPullDistance(0);
    }
  }, [clearSlideTimer, flushViews, load]);

  useEffect(() => {
    refreshFeedRef.current = () => void refreshFeed();
  }, [refreshFeed]);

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

  const trackInteraction = useCallback(
    (game: FeedGame, type: FeedEventType, value?: number) => {
      if (!sessionIdRef.current) {
        sessionIdRef.current = getFeedSessionId();
      }

      const kind: ViewerInteraction["kind"] =
        type === "play_time" ? "play" : type;
      const interaction: ViewerInteraction = {
        gameId: game.id,
        kind,
        at: Date.now(),
        value,
        tags: game.hashtags,
        template: game.template_slug,
        creatorId: game.creator_id,
      };

      sessionInteractionsRef.current.push(interaction);
      if (sessionInteractionsRef.current.length > 120) {
        sessionInteractionsRef.current.shift();
      }

      const position = cardsRef.current.findIndex(
        (card) => card.kind === "game" && card.game.id === game.id,
      );

      trackFeedEvent({
        userId,
        gameId: game.id,
        gameMeta: {
          tags: game.hashtags,
          template: game.template_slug,
          creatorId: game.creator_id,
        },
        type,
        value,
        rankPosition: position >= 0 ? position : undefined,
        sessionId: sessionIdRef.current,
        refreshSeed: refreshSeedRef.current,
        source: "feed",
      });
    },
    [userId],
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

    const applyCounts = (amount: number) => {
      const transform = (game: FeedGame) =>
        game.id === gameId ? applyCountDelta(game, kind, amount) : game;

      poolRef.current = poolRef.current.map(transform);
      cardsRef.current = cardsRef.current.map((card) =>
        card.kind === "game"
          ? { kind: "game", game: transform(card.game) }
          : card,
      );
      setCards(cardsRef.current);

      const updated = poolRef.current.find((game) => game.id === gameId);
      if (updated) selectorRef.current?.updateGame(updated);
    };

    setPending((current) => ({ ...current, [pendingKey]: true }));
    setReactions((current) =>
      flipReaction(current, user.id, kind, gameId, !wasActive),
    );
    applyCounts(delta);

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
      applyCounts(-delta);
      showToast(reactionErrorMessage(requestError), "error");
    } else {
      const gameCard = cardsRef.current.find(
        (card) => card.kind === "game" && card.game.id === gameId,
      );
      if (gameCard?.kind === "game") {
        const game = gameCard.game;
        if (kind === "liked") {
          trackInteraction(game, wasActive ? "unlike" : "like");
        } else {
          trackInteraction(game, wasActive ? "unsave" : "save");
        }
      }
    }

    setPending((current) => {
      const next = { ...current };
      delete next[pendingKey];
      return next;
    });
  }

  function handlePlay(game: FeedGame) {
    trackInteraction(game, "open");
    setActiveGame(game);
  }

  function handlePlayTime(game: FeedGame, seconds: number) {
    if (seconds > 0) trackInteraction(game, "play_time", seconds);
  }

  function handleComplete(game: FeedGame) {
    trackInteraction(game, "complete");
  }

  // Removing a game from the feed also needs a replacement card immediately,
  // because only the current card is mounted.
  function replaceCurrentCard() {
    appendNext();

    if (cardsRef.current.length === 0) {
      activeIndexRef.current = 0;
      setActiveIndex(0);
      return;
    }

    activeIndexRef.current = cardsRef.current.length - 1;
    setActiveIndex(activeIndexRef.current);
    setCards(cardsRef.current);
  }

  function handleNotInterested(game: FeedGame) {
    trackInteraction(game, "not_interested");
    selectorRef.current?.remove(game.id);
    poolRef.current = poolRef.current.filter((item) => item.id !== game.id);
    cardsRef.current = cardsRef.current.filter(
      (card) => card.kind !== "game" || card.game.id !== game.id,
    );
    replaceCurrentCard();
    showToast("Got it — we'll show fewer games like this.", "success");
  }

  function handleHideCreator(game: FeedGame) {
    trackInteraction(game, "hide_creator");
    selectorRef.current?.removeCreator(game.creator_id);
    poolRef.current = poolRef.current.filter(
      (item) => item.creator_id !== game.creator_id,
    );
    cardsRef.current = cardsRef.current.filter(
      (card) => card.kind !== "game" || card.game.creator_id !== game.creator_id,
    );
    replaceCurrentCard();
    showToast(
      game.creator_username
        ? `Hidden — you'll see fewer games from @${game.creator_username}.`
        : "Hidden — you'll see fewer games from this creator.",
      "success",
    );
  }

  function handleCardDwell(game: FeedGame, ms: number, opened: boolean) {
    const dwell = Math.max(0, Math.min(600000, Math.round(ms)));
    if (dwell >= 400) trackInteraction(game, "impression", dwell);
    if (!opened && dwell < 1200) trackInteraction(game, "skip", dwell);
  }

  function handleComment(game: FeedGame) {
    trackInteraction(game, "comment");
  }

  function handleShare(game: FeedGame) {
    trackInteraction(game, "share");
  }

  function handleReported(game: FeedGame) {
    trackInteraction(game, "report");
    selectorRef.current?.remove(game.id);
    poolRef.current = poolRef.current.filter((item) => item.id !== game.id);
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

  // Card tags jump to the dedicated Search page.
  const openTag = (tag: string) => {
    router.push(`/search?q=${encodeURIComponent(`#${tag.replace(/^#/, "")}`)}`);
  };

  // Fit exactly one 9:16 card inside the single-card stage.
  useEffect(() => {
    const element = stageRef.current;
    if (!element) return;

    const update = () => {
      const width = element.clientWidth;
      const height = element.clientHeight;
      if (width <= 0 || height <= 0) return;

      const cardWidth = Math.min(width - 24, ((height - 16) * 9) / 16, 440);
      setCardSize({ width: cardWidth, height: (cardWidth * 16) / 9 });
      stageHeightRef.current = height;
    };

    queueMicrotask(update);

    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [loading]);

  // Keyboard navigation: one card per key press, except while typing.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (activeGame || reportGame || commentsGame) return;

      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target.closest('input, textarea, select, [contenteditable="true"]')
      ) {
        return;
      }

      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;

      event.preventDefault();
      if (event.key === "ArrowDown") slideTo(1);
      else slideTo(-1);
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeGame, commentsGame, loading, reportGame, slideTo]);

  // Touch + pointer drag with live tracking. Touch events are primary on
  // phones; pointer events cover mouse/pen without double-handling touches.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || loading) return;
    if (activeGame || reportGame || commentsGame) return;

    let wheelAccum = 0;
    let wheelResetTimer: number | null = null;

    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) return;
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest("button, a, input, textarea, select, [role='button']")
      ) {
        return;
      }
      startDrag(event.touches[0].clientY);
    };

    const onTouchMove = (event: TouchEvent) => {
      if (event.touches.length !== 1) return;
      moveDrag(event.touches[0].clientY, true);
      if (dragRef.current.active && event.cancelable) event.preventDefault();
    };

    const onTouchEnd = (event: TouchEvent) => {
      endDrag(event.changedTouches[0]?.clientY ?? dragRef.current.startY);
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType === "touch" || event.button !== 0) return;
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest("button, a, input, textarea, select, [role='button']")
      ) {
        return;
      }
      startDrag(event.clientY);
      try {
        stage.setPointerCapture(event.pointerId);
      } catch {
        // Capture is best-effort.
      }
    };

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      moveDrag(event.clientY, true);
      if (dragRef.current.active && event.cancelable) event.preventDefault();
    };

    const onPointerUp = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      endDrag(event.clientY);
      try {
        stage.releasePointerCapture(event.pointerId);
      } catch {
        // Capture is best-effort.
      }
    };

    const onPointerCancel = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      endDrag(event.clientY);
    };

    const onWheel = (event: WheelEvent) => {
      if (refreshingRef.current || navLockRef.current) return;

      if (event.deltaY > 40) {
        wheelAccum = 0;
        slideTo(1);
        return;
      }

      if (event.deltaY >= -40) return;

      if (activeIndexRef.current > 0) {
        wheelAccum = 0;
        slideTo(-1);
        return;
      }

      wheelAccum += -event.deltaY;
      if (wheelResetTimer !== null) window.clearTimeout(wheelResetTimer);
      wheelResetTimer = window.setTimeout(() => {
        wheelAccum = 0;
      }, 350);

      if (wheelAccum > 140) {
        wheelAccum = 0;
        void refreshFeed();
      }
    };

    stage.addEventListener("touchstart", onTouchStart, { passive: true });
    stage.addEventListener("touchmove", onTouchMove, { passive: false });
    stage.addEventListener("touchend", onTouchEnd, { passive: true });
    stage.addEventListener("touchcancel", onTouchEnd, { passive: true });
    stage.addEventListener("pointerdown", onPointerDown);
    stage.addEventListener("pointermove", onPointerMove);
    stage.addEventListener("pointerup", onPointerUp);
    stage.addEventListener("pointercancel", onPointerCancel);
    stage.addEventListener("wheel", onWheel, { passive: true });

    return () => {
      stage.removeEventListener("touchstart", onTouchStart);
      stage.removeEventListener("touchmove", onTouchMove);
      stage.removeEventListener("touchend", onTouchEnd);
      stage.removeEventListener("touchcancel", onTouchEnd);
      stage.removeEventListener("pointerdown", onPointerDown);
      stage.removeEventListener("pointermove", onPointerMove);
      stage.removeEventListener("pointerup", onPointerUp);
      stage.removeEventListener("pointercancel", onPointerCancel);
      stage.removeEventListener("wheel", onWheel);
      if (wheelResetTimer !== null) window.clearTimeout(wheelResetTimer);
    };
  }, [
    activeGame,
    commentsGame,
    endDrag,
    loading,
    moveDrag,
    refreshFeed,
    reportGame,
    slideTo,
    startDrag,
  ]);

  function openReport(game: FeedGame) {
    if (!user) {
      openAuthModal("Sign in to report a game.");
      return;
    }

    setReportGame(game);
  }

  function playNextGame() {
    if (!activeGame) return;

    markSeen(activeGame.id);
    appendNext();
    const lastGameCard = [...cardsRef.current]
      .reverse()
      .find((card): card is Extract<FeedCard, { kind: "game" }> => card.kind === "game");

    if (lastGameCard) {
      const index = cardsRef.current.lastIndexOf(lastGameCard);
      activeIndexRef.current = index;
      setActiveIndex(index);
    }

    setActiveGame(lastGameCard?.game ?? null);
  }

  const cardStyle: CSSProperties | undefined =
    cardSize.width > 0
      ? { width: cardSize.width, height: cardSize.height }
      : undefined;

  // Exactly one card is ever rendered: the active slot of the selection queue.
  const currentCard = cards[activeIndex] ?? cards[0] ?? null;
  const currentGame = currentCard?.kind === "game" ? currentCard.game : null;
  const slidingGame =
    sliding?.card.kind === "game" ? sliding.card.game : null;
  const slidingAd = sliding?.card.kind === "ad" ? sliding.card : null;

  return (
    <div className="relative flex flex-1 flex-col">
      <h1 className="sr-only">
        ForgeVyn – Free Browser Games to Play, Build and Earn
      </h1>
      <h2 className="sr-only">Trending community-made browser games</h2>

      {showFypDebug && fypDebug && (
        <pre className="pointer-events-none fixed bottom-16 left-2 z-30 max-w-[300px] whitespace-pre-wrap rounded-lg border border-white/10 bg-black/80 p-2 text-[9px] leading-tight text-emerald-300 backdrop-blur">
          {fypDebug}
        </pre>
      )}

      {(pullDistance > 0 || refreshing) && (
        <div className="pointer-events-none absolute left-1/2 top-2 z-40 -translate-x-1/2">
          <div className="flex items-center gap-2 rounded-full border border-white/10 bg-black/75 px-3.5 py-1.5 text-[11px] font-medium text-white/90 shadow-lg backdrop-blur">
            {refreshing ? (
              <Loader className="h-3.5 w-3.5 animate-spin text-accent" />
            ) : (
              <RefreshCw
                className="h-3.5 w-3.5 text-accent transition-transform duration-100"
                style={{
                  transform: `rotate(${Math.min(180, (pullDistance / 72) * 180)}deg)`,
                }}
              />
            )}
            {refreshing
              ? "Refreshing feed…"
              : pullDistance >= 72
                ? "Release to refresh"
                : "Pull down to refresh"}
          </div>
        </div>
      )}

      {currentGame && !refreshing && pullDistance === 0 && (
        <button
          type="button"
          onClick={() => void refreshFeed()}
          aria-label="Refresh feed"
          className="animate-fade-in absolute left-1/2 top-3 z-20 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-white/10 bg-black/45 px-3 py-1 text-[11px] font-medium text-white/80 backdrop-blur transition-colors hover:bg-black/65 hover:text-white"
        >
          <RefreshCw className="h-3 w-3" />
          Swipe up · Pull down to refresh
        </button>
      )}

      {loading && !currentCard ? (
        <div className="flex flex-1 items-center justify-center px-4">
          <FeedSkeleton />
        </div>
      ) : error && !currentCard ? (
        <div className="flex flex-1 items-center justify-center px-4">
          <FeedError message={error} onRetry={retryFetch} />
        </div>
      ) : !currentCard ? (
        <div className="flex flex-1 items-center justify-center px-4">
          <EmptyState />
        </div>
      ) : (
        <div
          ref={stageRef}
          className="relative h-[calc(100dvh-4rem)] w-full touch-pan-x overflow-hidden sm:h-dvh"
          aria-label="Game feed"
          aria-live="polite"
        >
          <div
            className="absolute inset-0 will-change-transform"
            style={{
              transform: `translateY(${dragY + pullDistance}px)`,
              transition: animating
                ? "transform 260ms cubic-bezier(0.22, 1, 0.36, 1)"
                : "none",
            }}
          >
            <div
              key={`active-${currentCard.kind === "game" ? currentCard.game.id : currentCard.id}`}
              className="absolute inset-x-0 top-0 flex h-full items-center justify-center px-3 py-2"
            >
              {currentCard.kind === "ad" ? (
                <div className="h-full w-full max-w-[420px]">
                  <VignetteAdCard groupGameIds={currentCard.groupGameIds} />
                </div>
              ) : (
                <ShortsCard
                  game={currentCard.game}
                  cardStyle={cardStyle}
                  liked={likedIds.has(currentCard.game.id)}
                  saved={savedIds.has(currentCard.game.id)}
                  likeDisabled={Boolean(user) && (!reactionsReady || Boolean(pending[`liked:${currentCard.game.id}`]))}
                  saveDisabled={Boolean(user) && (!reactionsReady || Boolean(pending[`saved:${currentCard.game.id}`]))}
                  onPlay={() => handlePlay(currentCard.game)}
                  onLike={() => toggleReaction("liked", currentCard.game.id)}
                  onSave={() => toggleReaction("saved", currentCard.game.id)}
                  onTag={openTag}
                  onReport={() => openReport(currentCard.game)}
                  onComments={() => setCommentsGame(currentCard.game)}
                  onSeen={() => markSeen(currentCard.game.id)}
                  onDwell={(ms, opened) => handleCardDwell(currentCard.game, ms, opened)}
                  onShare={() => handleShare(currentCard.game)}
                  onNotInterested={() => handleNotInterested(currentCard.game)}
                  onHideCreator={() => handleHideCreator(currentCard.game)}
                />
              )}
            </div>

            {sliding && (
              <div
                key={`slide-${sliding.card.kind === "game" ? sliding.card.game.id : sliding.card.id}-${sliding.direction}`}
                className="absolute inset-x-0 flex h-full items-center justify-center px-3 py-2"
                style={{ top: sliding.direction === 1 ? "100%" : "-100%" }}
                aria-hidden="true"
              >
                {slidingAd ? (
                  <div className="h-full w-full max-w-[420px]">
                    <VignetteAdCard groupGameIds={slidingAd.groupGameIds} />
                  </div>
                ) : slidingGame ? (
                  <ShortsCard
                    game={slidingGame}
                    cardStyle={cardStyle}
                    liked={likedIds.has(slidingGame.id)}
                    saved={savedIds.has(slidingGame.id)}
                    likeDisabled={Boolean(user) && (!reactionsReady || Boolean(pending[`liked:${slidingGame.id}`]))}
                    saveDisabled={Boolean(user) && (!reactionsReady || Boolean(pending[`saved:${slidingGame.id}`]))}
                    onPlay={() => handlePlay(slidingGame)}
                    onLike={() => toggleReaction("liked", slidingGame.id)}
                    onSave={() => toggleReaction("saved", slidingGame.id)}
                    onTag={openTag}
                    onReport={() => openReport(slidingGame)}
                    onComments={() => setCommentsGame(slidingGame)}
                    onSeen={() => markSeen(slidingGame.id)}
                    onDwell={(ms, opened) => handleCardDwell(slidingGame, ms, opened)}
                    onShare={() => handleShare(slidingGame)}
                    onNotInterested={() => handleNotInterested(slidingGame)}
                    onHideCreator={() => handleHideCreator(slidingGame)}
                  />
                ) : null}
              </div>
            )}
          </div>
        </div>
      )}

      {activeGame && (
        <GamePlayer
          key={activeGame.id}
          game={activeGame}
          userId={user?.id ?? null}
          onClose={() => setActiveGame(null)}
          onNext={playNextGame}
          onPlayTime={(seconds) => handlePlayTime(activeGame, seconds)}
          onComplete={() => handleComplete(activeGame)}
          onComment={() => handleComment(activeGame)}
        />
      )}

      {reportGame && (
        <ReportModal
          key={reportGame.id}
          game={reportGame}
          user={user}
          onClose={() => setReportGame(null)}
          onReported={() => handleReported(reportGame)}
        />
      )}

      {commentsGame && (
        <div
          className="animate-fade-in fixed inset-0 z-[140] flex items-end justify-center bg-black/70 backdrop-blur-sm sm:items-center sm:p-4"
          onClick={() => setCommentsGame(null)}
          role="dialog"
          aria-modal="true"
          aria-label={`Comments on ${commentsGame.title}`}
        >
          <div
            className="animate-slide-up h-[75dvh] w-full max-w-md overflow-hidden rounded-t-3xl border border-white/10 sm:h-[70dvh] sm:animate-pop sm:rounded-3xl"
            onClick={(event) => event.stopPropagation()}
          >
            <GameComments
              gameId={commentsGame.id}
              onClose={() => setCommentsGame(null)}
              onCommented={() => handleComment(commentsGame)}
            />
          </div>
        </div>
      )}
    </div>
  );
}

function ShortsCard({
  game,
  cardStyle,
  liked,
  saved,
  likeDisabled,
  saveDisabled,
  onPlay,
  onLike,
  onSave,
  onTag,
  onReport,
  onComments,
  onSeen,
  onDwell,
  onShare,
  onNotInterested,
  onHideCreator,
}: {
  game: FeedGame;
  cardStyle?: CSSProperties;
  liked: boolean;
  saved: boolean;
  likeDisabled: boolean;
  saveDisabled: boolean;
  onPlay: () => void;
  onLike: () => void;
  onSave: () => void;
  onTag: (tag: string) => void;
  onReport: () => void;
  onComments: () => void;
  onSeen: () => void;
  onDwell: (ms: number, opened: boolean) => void;
  onShare: () => void;
  onNotInterested: () => void;
  onHideCreator: () => void;
}) {
  const cardRef = useRef<HTMLElement | null>(null);
  const seenOnceRef = useRef(false);
  const lastTapRef = useRef(0);
  const [shareNotice, setShareNotice] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [burstKey, setBurstKey] = useState(0);

  const onSeenRef = useRef(onSeen);
  const onDwellRef = useRef(onDwell);
  const openedRef = useRef(false);
  const visibleSinceRef = useRef<number | null>(null);

  useEffect(() => {
    onSeenRef.current = onSeen;
    onDwellRef.current = onDwell;
  }, [onSeen, onDwell]);

  function burstLike() {
    setBurstKey((value) => value + 1);
    if (!liked && !likeDisabled) onLike();
  }

  function handleDoubleClick(event: ReactMouseEvent<HTMLElement>) {
    if ((event.target as HTMLElement).closest("button, a")) return;
    burstLike();
  }

  function handleTouchEnd(event: ReactTouchEvent<HTMLElement>) {
    if ((event.target as HTMLElement).closest("button, a")) return;

    const now = Date.now();
    if (now - lastTapRef.current < 300) burstLike();
    lastTapRef.current = now;
  }

  // A card counts as seen once it is mostly visible, and the time it stays
  // mostly visible is reported as a dwell impression (or a skip when short).
  useEffect(() => {
    const node = cardRef.current;
    if (!node) return;

    const flushDwell = () => {
      if (visibleSinceRef.current === null) return;

      const ms = performance.now() - visibleSinceRef.current;
      visibleSinceRef.current = null;
      const opened = openedRef.current;
      openedRef.current = false;

      if (ms >= 250) onDwellRef.current(ms, opened);
    };

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.6) {
            if (visibleSinceRef.current === null) {
              visibleSinceRef.current = performance.now();
            }

            if (!seenOnceRef.current) {
              seenOnceRef.current = true;
              onSeenRef.current();
            }
          } else if (entry.intersectionRatio < 0.25) {
            flushDwell();
          }
        }
      },
      { threshold: [0, 0.25, 0.6] },
    );

    observer.observe(node);
    return () => {
      observer.disconnect();
      flushDwell();
    };
  }, []);

  return (
    <article
      ref={cardRef}
      style={cardStyle}
      onDoubleClick={handleDoubleClick}
      onTouchEnd={handleTouchEnd}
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

      <div className="absolute inset-0 bg-gradient-to-t from-black/95 via-black/40 to-black/5" />

      {burstKey > 0 && (
        <span
          key={burstKey}
          className="animate-heart pointer-events-none absolute inset-0 z-20 flex items-center justify-center"
        >
          <Heart className="h-24 w-24 fill-white text-white drop-shadow-[0_0_24px_rgba(34,197,94,0.85)]" />
        </span>
      )}

      <div className="absolute right-3 top-3 z-20">
        <button
          type="button"
          onClick={() => setMenuOpen((value) => !value)}
          aria-label="Game options"
          aria-expanded={menuOpen}
          className="flex h-9 w-9 items-center justify-center rounded-full border border-white/15 bg-black/45 text-white/90 backdrop-blur-md transition-colors hover:bg-white/15"
        >
          <MoreHorizontal className="h-4 w-4" />
        </button>

        {menuOpen && (
          <div className="animate-pop absolute right-0 top-11 w-40 overflow-hidden rounded-xl border border-white/10 bg-[#0b1220] shadow-2xl">
            <button
              type="button"
              onClick={async () => {
                setMenuOpen(false);
                try {
                  await navigator.clipboard.writeText(
                    `${window.location.origin}/g/${game.id}`,
                  );
                  setShareNotice("Link copied");
                  onShare();
                  window.setTimeout(() => setShareNotice(null), 1800);
                } catch {
                  // Clipboard can be unavailable on insecure origins.
                }
              }}
              className="flex w-full items-center gap-2 px-3 py-2.5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/5 hover:text-accent"
            >
              <Copy className="h-3.5 w-3.5" />
              Copy link
            </button>
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                onNotInterested();
              }}
              className="flex w-full items-center gap-2 px-3 py-2.5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/5 hover:text-accent"
            >
              <EyeOff className="h-3.5 w-3.5" />
              Not interested
            </button>
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                onHideCreator();
              }}
              className="flex w-full items-center gap-2 px-3 py-2.5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/5 hover:text-accent"
            >
              <UserRound className="h-3.5 w-3.5" />
              {game.creator_username
                ? `Hide @${game.creator_username}`
                : "Hide this creator"}
            </button>
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                onReport();
              }}
              className="flex w-full items-center gap-2 px-3 py-2.5 text-xs font-medium text-slate-200 transition-colors hover:bg-rose-500/10 hover:text-rose-300"
            >
              <Flag className="h-3.5 w-3.5" />
              Report game
            </button>
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={() => {
          openedRef.current = true;
          onPlay();
        }}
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
        <button
          type="button"
          onClick={onComments}
          aria-label={`Comments on ${game.title}`}
          title="Comments"
          className="flex flex-col items-center gap-1.5 transition-transform hover:scale-105 active:scale-90"
        >
          <span className="flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-black/45 text-white backdrop-blur-md transition-colors hover:border-accent/40 hover:text-accent">
            <MessageSquare className="h-5 w-5" />
          </span>
          <span className="text-[11px] font-semibold text-white/90 drop-shadow">
            Comments
          </span>
        </button>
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

        <button
          type="button"
          onClick={() => setShareOpen(true)}
          aria-label={`Share ${game.title}`}
          title="Share"
          className="flex flex-col items-center gap-1.5 transition-transform hover:scale-105 active:scale-90"
        >
          <span className="flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-black/45 text-white backdrop-blur-md transition-colors hover:border-accent/40 hover:text-accent">
            <Share2 className="h-5 w-5" />
          </span>
          <span className="text-[11px] font-semibold text-white/90 drop-shadow">
            {shareNotice ?? "Share"}
          </span>
        </button>
      </div>

      <div className="absolute inset-x-0 bottom-0 space-y-2.5 p-5 pr-20">
        <h3 className="text-lg font-semibold text-white drop-shadow">
          {game.title}
        </h3>
        <div className="flex items-center gap-2">
          <Link
            href={`/profile/${game.creator_username ?? "unknown"}`}
            className="flex items-center gap-1.5 text-xs text-accent hover:underline"
          >
            <span className="flex h-5 w-5 items-center justify-center overflow-hidden rounded-full border border-white/15 bg-black/40 text-slate-400">
              {game.creator_avatar_url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={game.creator_avatar_url}
                  alt=""
                  className="h-full w-full object-cover"
                />
              ) : (
                <UserRound className="h-3 w-3" />
              )}
            </span>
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

      {shareOpen && (
        <ShareGameSheet
          game={{ id: game.id, title: game.title }}
          onClose={() => setShareOpen(false)}
          onShared={onShare}
        />
      )}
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
  const [pulse, setPulse] = useState(0);
  const activeClasses =
    tone === "rose"
      ? "border-rose-400/50 bg-rose-500/25 text-rose-400"
      : "border-accent/50 bg-accent/20 text-accent";

  return (
    <button
      type="button"
      onClick={() => {
        setPulse((value) => value + 1);
        onClick();
      }}
      aria-pressed={active}
      aria-label={label}
      title={label}
      disabled={disabled}
      className="flex flex-col items-center gap-1.5 transition-transform hover:scale-105 active:scale-90 disabled:cursor-wait disabled:hover:scale-100"
    >
      <span
        key={pulse}
        className={`relative flex h-11 w-11 items-center justify-center rounded-full border backdrop-blur-md transition-colors ${
          active ? activeClasses : "border-white/15 bg-black/45 text-white"
        } ${pulse > 0 ? "animate-pop" : ""}`}
      >
        {icon}
        {pulse > 0 && (
          <span
            aria-hidden="true"
            className="animate-ring pointer-events-none absolute inset-0 rounded-full border-2 border-current"
          />
        )}
      </span>
      <span
        key={`count-${pulse}`}
        className={`text-[11px] font-semibold text-white/90 drop-shadow ${
          pulse > 0 ? "animate-pop" : ""
        }`}
      >
        {formatCount(count)}
      </span>
    </button>
  );
}

type AdRequest = {
  kind: "revive" | "reward";
  rewardType?: string;
  requestId: string;
};

type GameSignal = {
  type: "GAME_OVER" | "PLAY_TIME_PING";
  seconds?: number;
  score?: number;
  highScore?: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function GamePlayer({
  game,
  userId,
  onClose,
  onNext,
  onPlayTime,
  onComplete,
  onComment,
}: {
  game: FeedGame;
  userId: string | null;
  onClose: () => void;
  onNext: () => void;
  onPlayTime?: (seconds: number) => void;
  onComplete?: () => void;
  onComment?: () => void;
}) {
  const code = game.game_code.trim();
  const isUrl = /^(https?:)?\/\//i.test(code);

  const [frameKey, setFrameKey] = useState(0);
  const [frameError, setFrameError] = useState<string | null>(null);
  const { showToast } = useToast();
  const [adRequest, setAdRequest] = useState<AdRequest | null>(null);
  const [adBusy, setAdBusy] = useState(false);
  const [signal, setSignal] = useState<GameSignal | null>(null);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [muted, setMuted] = useState(false);
  const [gameSaves, setGameSaves] = useState<Record<string, string> | null>(null);
  const [resolvedCode, setResolvedCode] = useState<string | null>(null);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [scoresOpen, setScoresOpen] = useState(false);
  const [scoreVersion, setScoreVersion] = useState(0);

  // URL-hosted games are pulled through a server allowlist and rendered inline
  // so they receive the same progress bridge as uploaded games.
  useEffect(() => {
    if (!isUrl) {
      queueMicrotask(() => {
        setResolvedCode(code);
        setSourceError(null);
      });
      return;
    }

    let cancelled = false;
    queueMicrotask(() => {
      setResolvedCode(null);
      setSourceError(null);
    });

    queueMicrotask(async () => {
      try {
        const response = await fetch(
          `/api/game/source?url=${encodeURIComponent(code)}`,
          { cache: "no-store" },
        );
        const payload = (await response.json().catch(() => ({}))) as {
          html?: string;
          error?: string;
        };

        if (cancelled) return;

        if (!response.ok || !payload.html) {
          setSourceError(payload.error ?? "This game could not be loaded.");
          return;
        }

        setResolvedCode(payload.html);
      } catch {
        if (!cancelled) setSourceError("This game could not be loaded right now.");
      }
    });

    return () => {
      cancelled = true;
    };
  }, [code, isUrl]);

  const savesRef = useRef<Record<string, string>>({});
  const pendingSavesRef = useRef<Record<string, string>>({});
  const pendingDeletesRef = useRef<Set<string>>(new Set());
  const clearSavesRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const loadedRef = useRef(false);

  // Keyboard events land on the focused element. When the player opens, move
  // focus into the game iframe so arrow keys / WASD reach the game immediately
  // instead of being swallowed by the feed's own key handlers.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      try {
        iframeRef.current?.focus();
      } catch {
        // Focus is best-effort across sandboxed frames.
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [game.id, frameKey]);
  const loggedRef = useRef<Set<string>>(new Set());
  const logCountRef = useRef(0);
  const playSessionRef = useRef<string>(crypto.randomUUID());
  const playSecondsRef = useRef(0);
  const openedAtRef = useRef(0);
  const completedRef = useRef(false);
  const scoreSubmittedRef = useRef(false);
  const onPlayTimeRef = useRef(onPlayTime);
  const onCompleteRef = useRef(onComplete);

  useEffect(() => {
    onPlayTimeRef.current = onPlayTime;
    onCompleteRef.current = onComplete;
  }, [onPlayTime, onComplete]);

  // Report real wall-clock play time when the player closes or switches games.
  useEffect(() => {
    openedAtRef.current = Date.now();

    return () => {
      const elapsed = Math.floor((Date.now() - openedAtRef.current) / 1000);
      const seconds = Math.min(
        3600,
        Math.max(playSecondsRef.current, Number.isFinite(elapsed) ? elapsed : 0),
      );
      if (seconds > 0) onPlayTimeRef.current?.(seconds);
    };
  }, []);

  function reloadFrame() {
    setFrameError(null);
    setAdRequest(null);
    setSignal(null);
    // Re-seed the fresh frame with the latest saves (not the stale load-time copy).
    setGameSaves({ ...savesRef.current });
    loadedRef.current = false;
    loggedRef.current.clear();
    logCountRef.current = 0;
    playSessionRef.current = crypto.randomUUID();
    playSecondsRef.current = 0;
    openedAtRef.current = Date.now();
    completedRef.current = false;
    scoreSubmittedRef.current = false;
    setFrameKey((key) => key + 1);
  }

  // Persist the sandboxed game's mirrored localStorage (high scores, unlocks).
  const flushSaves = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }

    // Signed-out progress always survives on this device; signing in merges it.
    saveLocalGameSaves(game.id, savesRef.current);

    if (!userId) return;

    const pending = pendingSavesRef.current;
    const deletes = [...pendingDeletesRef.current];
    const clearAll = clearSavesRef.current;

    pendingSavesRef.current = {};
    pendingDeletesRef.current = new Set();
    clearSavesRef.current = false;

    if (clearAll) {
      void supabase
        .from("game_saves")
        .delete()
        .eq("user_id", userId)
        .eq("game_id", game.id);
      return;
    }

    if (deletes.length > 0) {
      void supabase
        .from("game_saves")
        .delete()
        .eq("user_id", userId)
        .eq("game_id", game.id)
        .in("key", deletes);
    }

    const rows = Object.entries(pending).map(([key, value]) => ({
      user_id: userId,
      game_id: game.id,
      key,
      value,
      updated_at: new Date().toISOString(),
    }));

    if (rows.length > 0) {
      void supabase.from("game_saves").upsert(rows);
    }
  }, [userId, game.id]);

  const scheduleSave = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }

    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      flushSaves();
    }, 700);
  }, [flushSaves]);

  useEffect(() => {
    let cancelled = false;

    queueMicrotask(async () => {
      if (!userId) {
        const local = loadLocalGameSaves(game.id);
        savesRef.current = local;
        setGameSaves(local);
        return;
      }

      // A signed-in player may have used this device before signing in.
      const map = await mergeLocalGameSaves(userId, game.id);

      if (cancelled) return;

      savesRef.current = map;
      setGameSaves(map);
    });

    return () => {
      cancelled = true;
    };
  }, [game.id, userId]);

  useEffect(
    () => () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      flushSaves();
    },
    [flushSaves],
  );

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
      // srcDoc games have an opaque ("null") origin; reject anything else.
      if (event.source !== iframeRef.current?.contentWindow) return;
      if (event.origin !== "null") return;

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

        setAdRequest({
          kind,
          rewardType,
          requestId:
            typeof crypto !== "undefined" && "randomUUID" in crypto
              ? crypto.randomUUID()
              : `ad-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        });
        return;
      }

      if (
        data.type === "STORAGE_SET" ||
        data.type === "STORAGE_REMOVE" ||
        data.type === "STORAGE_CLEAR"
      ) {
        const detail = isRecord(data.detail) ? data.detail : {};

        if (data.type === "STORAGE_CLEAR") {
          clearSavesRef.current = true;
          savesRef.current = {};
          pendingSavesRef.current = {};
          pendingDeletesRef.current.clear();
          clearLocalGameSaves(game.id);
          scheduleSave();
          return;
        }

        const key =
          typeof detail.key === "string" ? detail.key.slice(0, 200) : "";
        if (!key) return;

        if (data.type === "STORAGE_SET") {
          const value =
            typeof detail.value === "string" ? detail.value.slice(0, 100000) : "";
          savesRef.current[key] = value;
          pendingSavesRef.current[key] = value;
          pendingDeletesRef.current.delete(key);
          writeLocalGameSave(game.id, key, value);
        } else {
          delete savesRef.current[key];
          delete pendingSavesRef.current[key];
          pendingDeletesRef.current.add(key);
          deleteLocalGameSave(game.id, key);
        }

        // Deliberately no setGameSaves here: `gameSaves` seeds srcDoc, and
        // changing it would reload the running iframe on every save.
        scheduleSave();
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

        const score =
          typeof detail.score === "number" && Number.isFinite(detail.score)
            ? Math.max(0, Math.floor(detail.score))
            : undefined;
        const highScore =
          typeof detail.highScore === "number" && Number.isFinite(detail.highScore)
            ? Math.max(0, Math.floor(detail.highScore))
            : undefined;

        if (data.type === "GAME_OVER") {
          if (!completedRef.current) {
            completedRef.current = true;
            onCompleteRef.current?.();
          }

          // High scores are also saved on every new best through STORAGE_SET;
          // this RPC keeps the monotonic leaderboard row in sync on game over.
          if (!scoreSubmittedRef.current && userId) {
            scoreSubmittedRef.current = true;
            const finalScore = Math.max(score ?? 0, highScore ?? 0);
            void supabase
              .rpc("submit_game_score", {
                p_game_id: game.id,
                p_score: finalScore,
                p_level: readBestLevel(savesRef.current),
              })
              .then(({ error: scoreError }) => {
                if (scoreError) {
                  scoreSubmittedRef.current = false;
                  return;
                }
                setScoreVersion((version) => version + 1);
              });
          }
        }

        setSignal({ type: data.type, seconds, score, highScore });
      }
    }

    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [game.id, frameKey, userId, scheduleSave]);

  function toggleMute() {
    const next = !muted;
    setMuted(next);
    iframeRef.current?.contentWindow?.postMessage(
      {
        source: "forgevyn-host",
        type: "SET_MUTED",
        detail: { muted: next },
      },
      "*",
    );
  }

  async function grantAdReward() {
    if (!adRequest || adBusy) return;

    const pending = adRequest;
    setAdBusy(true);

    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;

      if (!token) {
        showToast("Sign in to receive an ad reward.", "error");
        return;
      }

      // Only server-side intent/receipts; no client-supplied points, amounts,
      // or legacy balance writes.
      const response = await fetch("/api/ads/reward-intent", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          gameId: game.id,
          kind: pending.kind,
          requestId: pending.requestId,
        }),
      });

      const result = (await response.json().catch(() => null)) as
        | { ok?: boolean; receipt?: string; error?: string }
        | null;

      if (!response.ok || !result?.ok || !result.receipt) {
        showToast(result?.error ?? "Could not verify this ad reward.", "error");
        return;
      }

      iframeRef.current?.contentWindow?.postMessage(
        {
          source: "forgevyn-host",
          type: "REWARD_GRANTED",
          detail: {
            granted: true,
            kind: pending.kind,
            rewardType: pending.rewardType ?? null,
          },
        },
        "*",
      );

      setAdRequest(null);
    } catch {
      showToast("Could not verify this ad reward. Try again.", "error");
    } finally {
      setAdBusy(false);
    }
  }

  function reportLoadFailure() {
    const message = "Game failed to load.";
    void logGameCrash({ gameId: game.id, userId, message });
    setFrameError(message);
  }

  const renderCode = isUrl ? resolvedCode : code;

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
            onClick={toggleMute}
            aria-pressed={muted}
            aria-label={muted ? "Unmute game" : "Mute game"}
            title={muted ? "Unmute game" : "Mute game"}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-2.5 text-slate-200 transition-colors hover:border-white/20 hover:text-white"
          >
            {muted ? (
              <VolumeX className="h-3.5 w-3.5" />
            ) : (
              <Volume2 className="h-3.5 w-3.5" />
            )}
          </button>

          <button
            type="button"
            onClick={() => setCommentsOpen((value) => !value)}
            aria-pressed={commentsOpen}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-2.5 text-slate-200 transition-colors hover:border-white/20 hover:text-white"
          >
            <MessageSquare className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Comments</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setScoresOpen((value) => !value);
              setCommentsOpen(false);
            }}
            aria-pressed={scoresOpen}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-2.5 text-slate-200 transition-colors hover:border-white/20 hover:text-white"
          >
            <Trophy className="h-3.5 w-3.5 text-accent" />
            <span className="hidden sm:inline">Scores</span>
          </button>

          {signal && (
            <span className="hidden rounded-full border border-accent/30 bg-accent/10 px-2.5 py-1 text-accent sm:inline-flex">
              {signal.type === "GAME_OVER"
                ? signal.highScore !== undefined
                  ? `Best ${signal.highScore.toLocaleString()}`
                  : "Game over"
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
            {frameError || sourceError ? (
              <GameCrashFallback onReload={reloadFrame} onNext={onNext} />
            ) : gameSaves === null || (isUrl && resolvedCode === null) ? (
              <div className="flex h-full w-full items-center justify-center bg-black">
                <Loader className="h-6 w-6 animate-spin text-accent" />
              </div>
            ) : renderCode ? (
              <>
                <iframe
                  ref={iframeRef}
                  key={`${game.id}-${frameKey}`}
                  srcDoc={injectHostBridge(
                    injectCrashBridge(renderCode),
                    gameSaves ?? {},
                  )}
                  title={game.title}
                  tabIndex={0}
                  className="h-full w-full border-0 bg-black outline-none"
                  sandbox="allow-scripts"
                  onLoad={() => {
                    loadedRef.current = true;
                    try {
                      iframeRef.current?.focus();
                    } catch {
                      // Focus is best-effort across sandboxed frames.
                    }
                    if (muted) {
                      iframeRef.current?.contentWindow?.postMessage(
                        {
                          source: "forgevyn-host",
                          type: "SET_MUTED",
                          detail: { muted: true },
                        },
                        "*",
                      );
                    }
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
                        disabled={adBusy}
                        className="flex items-center gap-2 rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-[#04120a] transition hover:brightness-110 disabled:opacity-60"
                      >
                        <Play className="h-4 w-4 fill-current" />
                        {adBusy ? "Verifying…" : "Grant reward"}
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
            <GameComments
              gameId={game.id}
              onClose={() => setCommentsOpen(false)}
              onCommented={onComment}
            />
          </div>
        )}

        {scoresOpen && (
          <div
            className="animate-slide-up absolute bottom-4 right-0 top-4 z-20 w-full max-w-sm overflow-hidden rounded-2xl border border-white/10 bg-[#0b1220] shadow-2xl sm:right-4 sm:border"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-white/[0.06] px-3 py-2">
              <span className="text-[11px] text-slate-500">Refreshing after each new best</span>
              <button
                type="button"
                onClick={() => setScoresOpen(false)}
                aria-label="Close scores"
                className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="h-[calc(100%-2.6rem)]">
              <GameLeaderboard gameId={game.id} refreshKey={scoreVersion} />
            </div>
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
  onReported,
}: {
  game: FeedGame;
  user: User | null;
  onClose: () => void;
  onReported?: () => void;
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
      onReported?.();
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
    <div className="mx-auto aspect-[9/16] max-h-[70dvh] w-full max-w-[440px] animate-pulse rounded-3xl border border-white/[0.04] bg-white/[0.04]" />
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

function EmptyState() {
  return (
    <div className="flex w-full max-w-md flex-col items-center gap-3 rounded-2xl border border-dashed border-white/10 px-6 py-20 text-center">
      <Gamepad2 className="h-10 w-10 text-slate-500" />
      <h3 className="font-semibold text-white">No games yet</h3>
      <p className="max-w-sm text-sm text-slate-400">
        No published games yet — be the first to build one in Studio.
      </p>
    </div>
  );
}
