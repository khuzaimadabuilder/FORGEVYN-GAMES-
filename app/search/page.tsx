"use client";

import {
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Gamepad2, Loader, Search, UserRound } from "lucide-react";
import { supabase } from "@/lib/supabase/client";
import { useAuth } from "@/components/auth-modal";
import { loadFeed } from "@/lib/feed/client";
import {
  GAME_CATEGORIES,
  GAME_CATEGORY_LABELS,
  isGameCategory,
} from "@/lib/games/categories";

type Tab = "all" | "accounts" | "games";

type AccountResult = {
  id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  bio: string;
  clicks_given: number;
  clicks_received: number;
};

const RECENT_KEY = "forgevyn:recent-searches:v1";

type GameResult = {
  id: string;
  title: string;
  thumbnail_url: string | null;
  hashtags: string[];
  likes_count: number;
  created_at: string;
  category: string | null;
};

const TABS: Array<{ value: Tab; label: string }> = [
  { value: "all", label: "All" },
  { value: "accounts", label: "Accounts" },
  { value: "games", label: "Games" },
];

export default function SearchPage() {
  return (
    <Suspense
      fallback={
        <div className="flex flex-1 items-center justify-center py-24">
          <Loader className="h-6 w-6 animate-spin text-accent" />
        </div>
      }
    >
      <SearchContent />
    </Suspense>
  );
}

function SearchContent() {
  const params = useSearchParams();
  const { user } = useAuth();
  const [query, setQuery] = useState(params.get("q") ?? "");
  const [tab, setTab] = useState<Tab>("all");
  const [category, setCategory] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<AccountResult[]>([]);
  const [rankedGames, setRankedGames] = useState<GameResult[]>([]);
  const [accountsLoading, setAccountsLoading] = useState(true);
  const [gamesLoading, setGamesLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [devIds, setDevIds] = useState<Set<string>>(new Set());
  const [recent, setRecent] = useState<string[]>([]);
  const searchRef = useRef<HTMLInputElement | null>(null);

  const userId = user?.id ?? null;

  // "/" jumps into search from anywhere on the page.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/") return;

      const target = event.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return;
      }

      event.preventDefault();
      searchRef.current?.focus();
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      try {
        const raw = window.localStorage.getItem(RECENT_KEY);
        const parsed: unknown = raw ? JSON.parse(raw) : [];
        if (Array.isArray(parsed)) {
          setRecent(parsed.filter((item): item is string => typeof item === "string"));
        }
      } catch {
        // Recent searches are optional.
      }
    });
  }, []);

  function remember(term: string) {
    const clean = term.trim();
    if (!clean) return;

    const next = [clean, ...recent.filter((item) => item !== clean)].slice(0, 6);
    setRecent(next);

    try {
      window.localStorage.setItem(RECENT_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage failures.
    }
  }

  function clearRecent() {
    setRecent([]);
    try {
      window.localStorage.removeItem(RECENT_KEY);
    } catch {
      // Ignore storage failures.
    }
  }

  // Ranked once per viewer: engagement, hold time, interests and discovery
  // slots all come from the shared feed ranking.
  useEffect(() => {
    let cancelled = false;

    queueMicrotask(async () => {
      setGamesLoading(true);

      try {
        const result = await loadFeed(userId);
        if (cancelled) return;

        setRankedGames(
          result.games.map((game) => ({
            id: game.id,
            title: game.title,
            thumbnail_url: game.thumbnail_url,
            hashtags: game.hashtags,
            likes_count: game.likes_count,
            created_at: game.created_at,
            category: game.category ?? null,
          })),
        );
      } catch {
        if (!cancelled) setError("Could not load games.");
      } finally {
        if (!cancelled) setGamesLoading(false);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [userId]);

  useEffect(() => {
    let cancelled = false;
    const term = query.trim().replace(/^#/, "");

    const timer = window.setTimeout(async () => {
      setAccountsLoading(true);

      const accountQuery = supabase
        .from("profiles")
        .select(
          "id, username, display_name, avatar_url, bio, clicks_given, clicks_received",
        )
        .order("clicks_received", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(24);

      if (term) {
        accountQuery.or(
          `username.ilike.%${term}%,display_name.ilike.%${term}%`,
        );
      }

      const { data, error: accountError } = await accountQuery;

      if (cancelled) return;

      const rows = (data ?? []) as AccountResult[];
      setAccounts(rows);
      if (accountError) setError(accountError.message);

      if (rows.length > 0) {
        const { data: devs } = await supabase
          .from("developer_profiles")
          .select("id")
          .in("id", rows.map((row) => row.id));

        if (!cancelled) {
          setDevIds(new Set((devs ?? []).map((row) => row.id as string)));
        }
      }

      setAccountsLoading(false);
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query]);

  const games = useMemo(() => {
    const term = query.trim().replace(/^#/, "").toLowerCase();

    return rankedGames.filter((game) => {
      if (category !== null && game.category !== category) return false;
      if (!term) return true;

      return (
        game.title.toLowerCase().includes(term) ||
        game.hashtags.some((tag) =>
          tag.replace(/^#/, "").toLowerCase().includes(term),
        )
      );
    });
  }, [rankedGames, query, category]);

  const availableCategories = useMemo(() => {
    const present = new Set<string>();
    for (const game of rankedGames) {
      if (game.category) present.add(game.category);
    }

    const known = GAME_CATEGORIES.filter((value) => present.has(value));
    const unknown = [...present]
      .filter((value) => !isGameCategory(value))
      .sort((a, b) => a.localeCompare(b));

    return [...known, ...unknown];
  }, [rankedGames]);

  const showAccounts = tab === "all" || tab === "accounts";
  const showGames = tab === "all" || tab === "games";
  const term = query.trim().replace(/^#/, "");

  return (
    <div className="mx-auto w-full max-w-5xl pb-10">
      <div className="sticky top-0 z-30 border-b border-white/[0.06] bg-background/90 px-4 pb-3 pt-6 backdrop-blur-xl sm:px-6">
        <h1 className="text-2xl font-semibold tracking-tight text-white sm:text-3xl">
          Search Games and Creators
        </h1>

        <div className="relative mt-4">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input
            ref={searchRef}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") remember(query);
              if (event.key === "Escape") event.currentTarget.blur();
            }}
            placeholder="Search accounts, games or #tags"
            aria-label="Search ForgeVyn"
            autoFocus
            className="h-11 w-full rounded-xl border border-white/[0.08] bg-white/[0.04] pl-10 pr-4 text-sm text-white placeholder:text-slate-500 transition-shadow focus:border-accent/50 focus:outline-none focus:ring-2 focus:ring-accent/30"
          />
        </div>

        <div className="mt-3 inline-flex rounded-full border border-white/[0.08] bg-white/[0.03] p-1">
          {TABS.map((item) => (
            <button
              key={item.value}
              type="button"
              onClick={() => setTab(item.value)}
              aria-pressed={tab === item.value}
              className={`rounded-full px-4 py-1.5 text-sm font-medium transition-all ${
                tab === item.value
                  ? "bg-white/10 text-white shadow-sm"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {query.trim() === "" && recent.length > 0 && (
          <div className="animate-fade-in mt-3 flex flex-wrap items-center gap-2">
            <span className="text-[11px] uppercase tracking-wide text-slate-500">
              Recent
            </span>
            {recent.map((term) => (
              <button
                key={term}
                type="button"
                onClick={() => setQuery(term)}
                className="rounded-full border border-white/[0.08] bg-white/[0.04] px-2.5 py-1 text-xs text-slate-300 transition-colors hover:border-accent/40 hover:text-accent"
              >
                {term}
              </button>
            ))}
            <button
              type="button"
              onClick={clearRecent}
              className="text-xs text-slate-500 hover:text-rose-300"
            >
              Clear
            </button>
          </div>
        )}
      </div>

      <div className="px-4 sm:px-6">
      {error && (
        <p className="mt-4 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
          {error}
        </p>
      )}

      <div className="mt-6 space-y-8">
        {showAccounts && (
          <section>
            <h2 className="mb-3 text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">
              Creator accounts
            </h2>
            {accountsLoading ? (
              <div className="grid gap-2 sm:grid-cols-2">
                {Array.from({ length: 4 }, (_, index) => (
                  <div
                    key={index}
                    className="flex items-center gap-3 rounded-2xl border border-white/[0.08] bg-white/[0.03] p-3"
                  >
                    <div className="skeleton-shimmer h-11 w-11 rounded-full" />
                    <div className="flex-1 space-y-2">
                      <div className="skeleton-shimmer h-3 w-28 rounded" />
                      <div className="skeleton-shimmer h-3 w-40 rounded" />
                    </div>
                  </div>
                ))}
              </div>
            ) : accounts.length === 0 ? (
              <p className="text-sm text-slate-500">No accounts found.</p>
            ) : (
              <ul className="grid gap-2 sm:grid-cols-2">
                {accounts.map((account) => (
                  <li key={account.id}>
                    <Link
                      href={`/profile/${account.username}`}
                      onClick={() => remember(query)}
                      className="group flex items-center gap-3 rounded-2xl border border-white/[0.08] bg-white/[0.03] p-3 transition-all hover:-translate-y-0.5 hover:border-accent/30"
                    >
                      <span className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/10 bg-black/30 text-slate-500">
                        {account.avatar_url ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={account.avatar_url}
                            alt=""
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <UserRound className="h-5 w-5" />
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          <span className="truncate text-sm font-medium text-white">
                            <Highlight
                              text={account.display_name ?? account.username}
                              term={term}
                            />
                          </span>
                          {devIds.has(account.id) && (
                            <span className="shrink-0 rounded border border-accent/30 bg-accent/15 px-1 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-accent">
                              Dev
                            </span>
                          )}
                        </span>
                        <span className="block truncate text-xs text-slate-500">
                          @
                          <Highlight text={account.username} term={term} />
                          {" · "}
                          {Number(account.clicks_received ?? 0)} clicked by
                        </span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        {showGames && (
          <section>
            <h2 className="mb-3 text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">
              Browser games
            </h2>
            {!gamesLoading && availableCategories.length > 0 && (
              <div className="mb-3 flex gap-2 overflow-x-auto pb-1">
                <button
                  type="button"
                  onClick={() => setCategory(null)}
                  aria-pressed={category === null}
                  className={chipClass(category === null)}
                >
                  All
                </button>
                {availableCategories.map((value) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setCategory(value)}
                    aria-pressed={category === value}
                    className={chipClass(category === value)}
                  >
                    {categoryLabel(value)}
                  </button>
                ))}
              </div>
            )}
            {gamesLoading ? (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                {Array.from({ length: 4 }, (_, index) => (
                  <div
                    key={index}
                    className="overflow-hidden rounded-2xl border border-white/[0.08] bg-white/[0.03]"
                  >
                    <div className="skeleton-shimmer aspect-[9/16]" />
                    <div className="space-y-2 p-3">
                      <div className="skeleton-shimmer h-3 w-24 rounded" />
                      <div className="skeleton-shimmer h-2.5 w-14 rounded" />
                    </div>
                  </div>
                ))}
              </div>
            ) : games.length === 0 ? (
              <p className="text-sm text-slate-500">
                {category
                  ? "No games in this category yet."
                  : "No games found."}
              </p>
            ) : (
              <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                {games.map((game) => (
                  <li key={game.id}>
                    <Link
                      href={`/?start=${game.id}`}
                      onClick={() => remember(query)}
                      className="group block overflow-hidden rounded-2xl border border-white/[0.08] bg-white/[0.03] transition-all hover:-translate-y-0.5 hover:border-accent/30"
                    >
                      <span className="relative block aspect-[9/16] overflow-hidden bg-[#0b1424]">
                        {game.thumbnail_url ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={game.thumbnail_url}
                            alt=""
                            loading="lazy"
                            className="h-full w-full object-cover transition-transform group-hover:scale-[1.02]"
                          />
                        ) : (
                          <span className="absolute inset-0 flex items-center justify-center text-slate-600">
                            <Gamepad2 className="h-8 w-8" />
                          </span>
                        )}
                      </span>
                      <span className="block px-3 py-2">
                        <span className="block truncate text-sm font-medium text-white">
                          <Highlight text={game.title} term={term} />
                        </span>
                        <span className="block text-[11px] text-slate-500">
                          {game.likes_count} likes
                        </span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>
      </div>
    </div>
  );
}

function Highlight({ text, term }: { text: string; term: string }) {
  const needle = term.trim().toLowerCase();
  if (!needle) return <>{text}</>;

  const lower = text.toLowerCase();
  const parts: ReactNode[] = [];
  let cursor = 0;
  let index = lower.indexOf(needle);

  while (index !== -1) {
    if (index > cursor) parts.push(text.slice(cursor, index));
    parts.push(
      <mark
        key={`${index}-${parts.length}`}
        className="rounded bg-accent/20 px-0.5 text-accent"
      >
        {text.slice(index, index + needle.length)}
      </mark>,
    );
    cursor = index + needle.length;
    index = lower.indexOf(needle, cursor);
  }

  if (cursor < text.length) parts.push(text.slice(cursor));
  return <>{parts}</>;
}

function categoryLabel(value: string): string {
  return isGameCategory(value)
    ? GAME_CATEGORY_LABELS[value]
    : value.charAt(0).toUpperCase() + value.slice(1);
}

function chipClass(active: boolean): string {
  return `shrink-0 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
    active
      ? "border-accent/50 bg-accent/10 text-accent"
      : "border-white/[0.08] bg-white/[0.04] text-slate-300 hover:text-white"
  }`;
}
