"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Gamepad2, Loader, Search, UserRound } from "lucide-react";
import { supabase } from "@/lib/supabase/client";
import { useAuth } from "@/components/auth-modal";
import { loadFeed } from "@/lib/feed/client";

type Tab = "all" | "accounts" | "games";

type AccountResult = {
  id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  bio: string;
};

type GameResult = {
  id: string;
  title: string;
  thumbnail_url: string | null;
  hashtags: string[];
  likes_count: number;
  created_at: string;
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
  const [accounts, setAccounts] = useState<AccountResult[]>([]);
  const [rankedGames, setRankedGames] = useState<GameResult[]>([]);
  const [accountsLoading, setAccountsLoading] = useState(true);
  const [gamesLoading, setGamesLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const userId = user?.id ?? null;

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
        .select("id, username, display_name, avatar_url, bio")
        .order("created_at", { ascending: false })
        .limit(24);

      if (term) {
        accountQuery.or(
          `username.ilike.%${term}%,display_name.ilike.%${term}%`,
        );
      }

      const { data, error: accountError } = await accountQuery;

      if (cancelled) return;

      setAccounts((data ?? []) as AccountResult[]);
      if (accountError) setError(accountError.message);
      setAccountsLoading(false);
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query]);

  const games = useMemo(() => {
    const term = query.trim().replace(/^#/, "").toLowerCase();
    if (!term) return rankedGames;

    return rankedGames.filter(
      (game) =>
        game.title.toLowerCase().includes(term) ||
        game.hashtags.some((tag) =>
          tag.replace(/^#/, "").toLowerCase().includes(term),
        ),
    );
  }, [rankedGames, query]);

  const showAccounts = tab === "all" || tab === "accounts";
  const showGames = tab === "all" || tab === "games";

  return (
    <div className="mx-auto w-full max-w-5xl px-4 pb-10 pt-6 sm:px-6">
      <h1 className="text-2xl font-semibold tracking-tight text-white sm:text-3xl">
        Search
      </h1>

      <div className="relative mt-4">
        <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search accounts, games or #tags"
          aria-label="Search ForgeVyn"
          autoFocus
          className="h-11 w-full rounded-xl border border-white/[0.08] bg-white/[0.04] pl-10 pr-4 text-sm text-white placeholder:text-slate-500 focus:border-accent/50 focus:outline-none focus:ring-2 focus:ring-accent/30"
        />
      </div>

      <div className="mt-4 flex gap-2">
        {TABS.map((item) => (
          <button
            key={item.value}
            type="button"
            onClick={() => setTab(item.value)}
            aria-pressed={tab === item.value}
            className={`rounded-xl border px-4 py-2 text-sm font-medium transition-colors ${
              tab === item.value
                ? "border-accent/50 bg-accent/10 text-accent"
                : "border-white/[0.08] bg-white/[0.03] text-slate-300 hover:text-white"
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {error && (
        <p className="mt-4 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
          {error}
        </p>
      )}

      <div className="mt-6 space-y-8">
        {showAccounts && (
          <section>
            <h2 className="mb-3 text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">
              Accounts
            </h2>
            {accountsLoading ? (
              <div className="flex justify-center py-10">
                <Loader className="h-5 w-5 animate-spin text-accent" />
              </div>
            ) : accounts.length === 0 ? (
              <p className="text-sm text-slate-500">No accounts found.</p>
            ) : (
              <ul className="grid gap-2 sm:grid-cols-2">
                {accounts.map((account) => (
                  <li key={account.id}>
                    <Link
                      href={`/profile/${account.username}`}
                      className="flex items-center gap-3 rounded-2xl border border-white/[0.08] bg-white/[0.03] p-3 transition-colors hover:border-accent/30"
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
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium text-white">
                          {account.display_name ?? account.username}
                        </span>
                        <span className="block truncate text-xs text-slate-500">
                          @{account.username}
                          {account.bio ? ` · ${account.bio}` : ""}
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
              Games
            </h2>
            {gamesLoading ? (
              <div className="flex justify-center py-10">
                <Loader className="h-5 w-5 animate-spin text-accent" />
              </div>
            ) : games.length === 0 ? (
              <p className="text-sm text-slate-500">No games found.</p>
            ) : (
              <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                {games.map((game) => (
                  <li key={game.id}>
                    <Link
                      href={`/?start=${game.id}`}
                      className="group block overflow-hidden rounded-2xl border border-white/[0.08] bg-white/[0.03] transition-colors hover:border-accent/30"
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
                          {game.title}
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
  );
}
