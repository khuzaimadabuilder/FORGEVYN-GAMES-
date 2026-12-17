"use client";

import { useEffect, useState } from "react";
import {
  Check,
  Link2,
  Loader,
  Search,
  Send,
  Share2,
  UserRound,
  X,
} from "lucide-react";
import { useAuth } from "@/components/auth-modal";
import { useToast } from "@/components/toast";
import { supabase } from "@/lib/supabase/client";
import { getClickConnections } from "@/lib/social/client";
import {
  gameShareUrl,
  shareGameToUser,
  type ShareableGame,
} from "@/lib/share";

type Person = {
  id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
};

export function ShareGameSheet({
  game,
  onClose,
  onShared,
}: {
  game: ShareableGame;
  onClose: () => void;
  onShared?: () => void;
}) {
  const { user, openAuthModal } = useAuth();
  const { showToast } = useToast();
  const [query, setQuery] = useState("");
  const [people, setPeople] = useState<Person[]>([]);
  const [searchResults, setSearchResults] = useState<Person[]>([]);
  const [loading, setLoading] = useState(true);
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [sentIds, setSentIds] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);

  const userId = user?.id ?? null;
  const url = typeof window === "undefined" ? "" : gameShareUrl(game.id);
  const term = query.trim();

  useEffect(() => {
    if (!userId) {
      queueMicrotask(() => setLoading(false));
      return;
    }

    let cancelled = false;

    queueMicrotask(async () => {
      const [summaries, connections] = await Promise.all([
        supabase.rpc("conversation_summaries"),
        getClickConnections(userId),
      ]);

      if (cancelled) return;

      const byId = new Map<string, Person>();

      for (const row of (summaries.data ?? []) as Array<Record<string, unknown>>) {
        if (typeof row.peer_id !== "string") continue;
        byId.set(row.peer_id, {
          id: row.peer_id,
          username: String(row.peer_username ?? "player"),
          display_name:
            typeof row.peer_display_name === "string"
              ? row.peer_display_name
              : null,
          avatar_url:
            typeof row.peer_avatar_url === "string"
              ? row.peer_avatar_url
              : null,
        });
      }

      for (const person of [
        ...(connections?.clicked ?? []),
        ...(connections?.clicking ?? []),
      ]) {
        if (!byId.has(person.id)) {
          byId.set(person.id, {
            id: person.id,
            username: person.username,
            display_name: person.display_name,
            avatar_url: person.avatar_url,
          });
        }
      }

      setPeople([...byId.values()]);
      setLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [userId]);

  useEffect(() => {
    if (term.length < 2) {
      queueMicrotask(() => setSearchResults([]));
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const { data } = await supabase
        .from("profiles")
        .select("id, username, display_name, avatar_url")
        .or(`username.ilike.%${term}%,display_name.ilike.%${term}%`)
        .limit(12);

      if (cancelled) return;

      setSearchResults(
        ((data ?? []) as Person[]).filter((person) => person.id !== userId),
      );
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [term, userId]);

  const visible = term.length >= 2 ? searchResults : people;

  async function sendTo(person: Person) {
    if (!user) {
      openAuthModal("Sign in to share games with friends.");
      return;
    }

    if (sendingId || sentIds.has(person.id)) return;

    setSendingId(person.id);
    setError(null);

    const result = await shareGameToUser(person.id, game);

    setSendingId(null);

    if (result) {
      setError(result);
    } else {
      setSentIds((current) => new Set(current).add(person.id));
      onShared?.();
    }
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(url);
      showToast("Game link copied.", "success");
      onShared?.();
    } catch {
      showToast("Could not copy the link.", "error");
    }
  }

  async function systemShare() {
    try {
      if (navigator.share) {
        await navigator.share({ title: game.title, url });
        onShared?.();
      } else {
        await copyLink();
      }
    } catch {
      // User cancelled.
    }
  }

  return (
    <div
      className="animate-fade-in fixed inset-0 z-[140] flex items-end justify-center bg-black/70 backdrop-blur-sm sm:items-center sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`Share ${game.title}`}
    >
      <div
        className="animate-slide-up flex max-h-[85dvh] w-full max-w-md flex-col overflow-hidden rounded-t-3xl border border-white/10 bg-[#0b1220] shadow-2xl sm:animate-pop sm:rounded-3xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-white/[0.06] px-4 py-3">
          <p className="text-sm font-semibold text-white">Share</p>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close share"
            className="rounded-lg p-2 text-slate-400 transition-colors hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex items-center gap-3 border-b border-white/[0.06] px-4 py-3">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-accent/25 bg-accent/10 text-accent">
            <Share2 className="h-5 w-5" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-white">{game.title}</p>
            <p className="truncate text-[11px] text-slate-500">{url}</p>
          </div>
          <button
            type="button"
            onClick={() => void copyLink()}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 text-xs font-medium text-slate-200 transition-colors hover:text-accent"
          >
            <Link2 className="h-3.5 w-3.5" />
            Copy
          </button>
        </div>

        {user ? (
          <>
            <div className="relative px-4 pt-3">
              <Search className="pointer-events-none absolute left-7 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search people"
                aria-label="Search people to share with"
                className="h-10 w-full rounded-xl border border-white/[0.08] bg-white/[0.04] pl-9 pr-3 text-sm text-white placeholder:text-slate-500 focus:border-accent/50 focus:outline-none focus:ring-2 focus:ring-accent/30"
              />
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
              {loading ? (
                <div className="space-y-2 p-2">
                  {Array.from({ length: 4 }, (_, index) => (
                    <div key={index} className="flex items-center gap-3">
                      <div className="skeleton-shimmer h-10 w-10 rounded-full" />
                      <div className="skeleton-shimmer h-3 w-32 rounded" />
                    </div>
                  ))}
                </div>
              ) : visible.length === 0 ? (
                <p className="px-3 py-8 text-center text-xs text-slate-500">
                  {term.length >= 2
                    ? "No players match that search."
                    : "No chats yet. Search for a player above."}
                </p>
              ) : (
                <ul>
                  {visible.map((person) => {
                    const sent = sentIds.has(person.id);
                    const sending = sendingId === person.id;

                    return (
                      <li key={person.id}>
                        <div className="flex items-center gap-3 rounded-xl px-2 py-2 transition-colors hover:bg-white/[0.04]">
                          <span className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/10 bg-black/30 text-slate-500">
                            {person.avatar_url ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={person.avatar_url}
                                alt=""
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <UserRound className="h-5 w-5" />
                            )}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium text-white">
                              {person.display_name ?? person.username}
                            </span>
                            <span className="block truncate text-xs text-slate-500">
                              @{person.username}
                            </span>
                          </span>
                          <button
                            type="button"
                            onClick={() => void sendTo(person)}
                            disabled={sending || sent}
                            className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors disabled:opacity-70 ${
                              sent
                                ? "bg-accent/15 text-accent"
                                : "border border-white/10 bg-white/5 text-slate-200 hover:text-accent"
                            }`}
                          >
                            {sending ? (
                              <Loader className="h-3.5 w-3.5 animate-spin" />
                            ) : sent ? (
                              <Check className="h-3.5 w-3.5" />
                            ) : (
                              <Send className="h-3.5 w-3.5" />
                            )}
                            {sent ? "Sent" : "Send"}
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </>
        ) : (
          <div className="px-4 py-6 text-center">
            <p className="text-sm text-white">Sign in to share with friends</p>
            <p className="mt-1 text-xs text-slate-500">
              Or copy the link above.
            </p>
            <button
              type="button"
              onClick={() => openAuthModal("Sign in to share games with friends.")}
              className="mt-4 h-10 rounded-xl bg-accent px-5 text-sm font-semibold text-[#04120a]"
            >
              Sign in
            </button>
          </div>
        )}

        {error && (
          <p className="border-t border-amber-400/20 bg-amber-400/10 px-4 py-2.5 text-[11px] text-amber-200">
            {error}
          </p>
        )}

        <div className="border-t border-white/[0.06] px-4 py-3">
          <button
            type="button"
            onClick={() => void systemShare()}
            className="flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-white/10 bg-white/5 text-sm font-medium text-slate-200 transition-colors hover:text-accent"
          >
            <Share2 className="h-4 w-4" />
            More sharing options
          </button>
        </div>
      </div>
    </div>
  );
}
