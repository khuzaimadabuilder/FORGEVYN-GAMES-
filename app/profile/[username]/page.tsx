"use client";
import { confirmDialog } from "@/components/confirm-dialog";

import { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  ArrowLeft,
  Flag,
  Loader,
  Lock,
  MessageCircle,
  MoreHorizontal,
  ShieldBan,
  UserRound,
} from "lucide-react";
import { useAuth } from "@/components/auth-modal";
import { ClickButton } from "@/components/click-button";
import { SafetyReportModal, type SafetyReportTarget } from "@/components/safety-report-modal";
import { ClickStats } from "@/components/click-stats";
import { supabase } from "@/lib/supabase/client";
import { createConversation } from "@/lib/chat/client";
import {
  blockUser,
  getProfileByUsername,
  getSocialState,
  unblockUser,
  type ProfileRow,
  type SocialState,
} from "@/lib/social/client";

export default function PublicProfilePage() {
  return (
    <Suspense
      fallback={
        <div className="flex flex-1 items-center justify-center py-24">
          <Loader className="h-6 w-6 animate-spin text-accent" />
        </div>
      }
    >
      <PublicProfileContent />
    </Suspense>
  );
}

function PublicProfileContent() {
  const params = useParams<{ username: string }>();
  const router = useRouter();
  const { user, loading, openAuthModal } = useAuth();

  const [profile, setProfile] = useState<ProfileRow | null>(null);
  const [social, setSocial] = useState<SocialState | null>(null);
  const [isDeveloper, setIsDeveloper] = useState(false);
  const [foundingDevNumber, setFoundingDevNumber] = useState<number | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statsVersion, setStatsVersion] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [reportTarget, setReportTarget] = useState<SafetyReportTarget | null>(null);

  const username = params?.username ?? "";

  const load = useCallback(async () => {
    if (!username) return;

    const row = await getProfileByUsername(username);
    if (!row) {
      setNotFound(true);
      return;
    }

    setProfile(row);

    const [socialState, developerResult] = await Promise.all([
      getSocialState(row.id),
      supabase
        .from("developer_profiles")
        .select("id, is_founding_dev, founding_dev_number")
        .eq("id", row.id)
        .maybeSingle(),
    ]);

    let devRow = developerResult.data;
    if (developerResult.error?.code === "PGRST204") {
      const fallback = await supabase
        .from("developer_profiles")
        .select("id")
        .eq("id", row.id)
        .maybeSingle();
      devRow = fallback.data as typeof devRow;
    }

    if (socialState) setSocial(socialState);
    setIsDeveloper(Boolean(devRow));
    setFoundingDevNumber(
      devRow?.is_founding_dev && typeof devRow.founding_dev_number === "number"
        ? devRow.founding_dev_number
        : null,
    );
  }, [username]);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

  async function startChat() {
    if (!user) {
      openAuthModal("Sign in to message this player.");
      return;
    }

    if (!profile) return;

    if (user.id === profile.id) {
      router.push("/messages");
      return;
    }

    setBusy(true);
    setError(null);

    const result = await createConversation(profile.id);
    if (result.error || !result.id) {
      setError(result.error ?? "Could not open a conversation.");
      setBusy(false);
      return;
    }

    router.push(`/messages/${result.id}`);
  }

  async function toggleBlock() {
    if (!user) {
      openAuthModal("Sign in to block a player.");
      return;
    }

    if (!profile || busy) return;

    if (
      !social?.blockedByMe &&
      !await confirmDialog(
        `Block @${profile.username}? They won't be able to click or message you.`,
      )
    ) {
      return;
    }

    setBusy(true);
    setError(null);

    const result = social?.blockedByMe
      ? await unblockUser(profile.id)
      : await blockUser(profile.id);

    if (result) {
      setError(result);
    } else {
      await load();
      setStatsVersion((value) => value + 1);
    }

    setBusy(false);
  }

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center py-24">
        <Loader className="h-6 w-6 animate-spin text-accent" />
      </div>
    );
  }

  if (notFound) {
    return (
      <div className="mx-auto w-full max-w-xl px-4 py-20 text-center">
        <h1 className="text-xl font-semibold text-white">Player not found</h1>
        <p className="mt-2 text-sm text-slate-400">
          There is no ForgeVyn profile with that username.
        </p>
        <Link
          href="/"
          className="mt-6 inline-flex rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-[#04120a]"
        >
          Back to feed
        </Link>
      </div>
    );
  }

  if (!profile) {
    return (
      <div className="flex flex-1 items-center justify-center py-24">
        <Loader className="h-6 w-6 animate-spin text-accent" />
      </div>
    );
  }

  const isSelf = user?.id === profile.id;

  return (
    <div className="mx-auto w-full max-w-2xl px-4 pb-16 pt-8 sm:px-6">
      <Link
        href="/"
        className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 transition-colors hover:text-accent"
      >
        <ArrowLeft className="h-4 w-4" />
        Back to feed
      </Link>

      <div className="mt-5 overflow-hidden rounded-3xl border border-white/[0.08] bg-white/[0.03]">
        <div className="h-24 bg-gradient-to-r from-[#0e1a2e] via-[#0c1d17] to-[#060913]" />

        <div className="px-5 pb-6">
          <div className="-mt-10 flex flex-wrap items-end justify-between gap-4">
            <div className="flex h-20 w-20 items-center justify-center overflow-hidden rounded-2xl border-4 border-[#060913] bg-black/40 text-slate-500">
              {profile.avatar_url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={profile.avatar_url}
                  alt=""
                  className="h-full w-full object-cover"
                />
              ) : (
                <UserRound className="h-8 w-8" />
              )}
            </div>

            {!isSelf && (
              <div className="flex flex-wrap items-center gap-2">
                <ClickButton
                  key={`${profile.id}-${social?.blockedByMe ?? false}`}
                  targetId={profile.id}
                  showCounts={false}
                  onChange={() => setStatsVersion((value) => value + 1)}
                />
                {!social?.blockedByMe && !social?.blockedMe && (
                  <button
                    type="button"
                    onClick={() => void startChat()}
                    disabled={busy}
                    className="inline-flex h-10 items-center gap-2 rounded-xl border border-accent/40 bg-accent/10 px-4 text-sm font-medium text-accent transition-colors hover:bg-accent/15 disabled:opacity-50"
                  >
                    <MessageCircle className="h-4 w-4" />
                    {busy ? "Opening…" : "Message"}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void toggleBlock()}
                  disabled={busy}
                  className="inline-flex h-10 items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-4 text-sm font-medium text-slate-300 transition-colors hover:border-rose-400/40 hover:text-rose-300 disabled:opacity-50"
                >
                  <ShieldBan className="h-4 w-4" />
                  {social?.blockedByMe ? "Unblock" : "Block"}
                </button>

                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setMenuOpen((open) => !open)}
                    aria-label="Profile options"
                    aria-expanded={menuOpen}
                    className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-slate-300 transition-colors hover:border-white/20 hover:text-white"
                  >
                    <MoreHorizontal className="h-4 w-4" />
                  </button>

                  {menuOpen && (
                    <div className="animate-pop absolute right-0 top-11 z-30 w-48 overflow-hidden rounded-xl border border-white/10 bg-[#0b1424] shadow-xl">
                      <button
                        type="button"
                        onClick={() => {
                          setMenuOpen(false);
                          if (!user) {
                            openAuthModal("Sign in to report a player.");
                            return;
                          }
                          setReportTarget({
                            type: "user",
                            userId: profile.id,
                            username: profile.username,
                          });
                        }}
                        className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-xs font-medium text-slate-200 transition-colors hover:bg-rose-500/10 hover:text-rose-300"
                      >
                        <Flag className="h-3.5 w-3.5" />
                        Report user
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          <h1 className="mt-4 flex flex-wrap items-center gap-2 text-2xl font-semibold text-white">
            {profile.display_name ?? profile.username}
            {isDeveloper && (
              <span className="rounded-md border border-accent/30 bg-accent/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-accent">
                Dev
              </span>
            )}
            {foundingDevNumber !== null && (
              <span className="rounded-md border border-amber-400/40 bg-amber-400/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-200">
                Founding Dev #{foundingDevNumber}
              </span>
            )}
            {profile.is_private && (
              <span className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-slate-300">
                <Lock className="h-3 w-3" />
                Private
              </span>
            )}
          </h1>
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm text-slate-400">@{profile.username}</p>
            {social?.clickedYou && !isSelf && (
              <span className="rounded-full border border-sky-400/30 bg-sky-400/10 px-2 py-0.5 text-[10px] font-medium text-sky-200">
                Clicked you
              </span>
            )}
          </div>

          {profile.is_private && !isSelf && !social?.clickedYou && (
            <p className="mt-3 rounded-xl border border-white/10 bg-white/[0.03] p-3 text-xs text-slate-400">
              This account is private. You can click back only after they click
              you.
            </p>
          )}

          {social?.blockedByMe && (
            <p className="mt-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
              You blocked this player. Unblock to interact again.
            </p>
          )}

          {profile.bio ? (
            <p className="mt-4 whitespace-pre-wrap text-sm leading-6 text-slate-300">
              {profile.bio}
            </p>
          ) : (
            <p className="mt-4 text-sm text-slate-500">No bio yet.</p>
          )}

          <div className="mt-5">
            <ClickStats
              key={`${profile.id}-${statsVersion}`}
              userId={profile.id}
              incomingLabel="Clicked by"
            />
          </div>

          {error && (
            <p className="mt-4 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
              {error}
            </p>
          )}
        </div>
      </div>

      {!user && (
        <p className="mt-4 text-center text-xs text-slate-500">
          Sign in to click and message players.
        </p>
      )}

      <ProfileGames creatorId={profile.id} />

      {reportTarget && (
        <SafetyReportModal target={reportTarget} onClose={() => setReportTarget(null)} />
      )}
    </div>
  );
}

function ProfileGames({ creatorId }: { creatorId: string }) {
  const [games, setGames] = useState<
    Array<{
      id: string;
      title: string;
      thumbnail_url: string | null;
      likes_count: number;
    }>
  >([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;

    queueMicrotask(async () => {
      const { data } = await supabase
        .from("games")
        .select("id, title, thumbnail_url, likes_count")
        .eq("creator_id", creatorId)
        .eq("status", "published")
        .order("created_at", { ascending: false })
        .limit(60);

      if (!cancelled) {
        setGames(
          (data ?? []) as Array<{
            id: string;
            title: string;
            thumbnail_url: string | null;
            likes_count: number;
          }>,
        );
        setLoading(false);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [creatorId]);

  if (loading) {
    return (
      <div className="mt-6 flex justify-center py-8">
        <Loader className="h-5 w-5 animate-spin text-accent" />
      </div>
    );
  }

  if (games.length === 0) return null;

  return (
    <section className="mt-8">
      <h2 className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-500">
        Posted games
      </h2>
      <ul className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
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
                    <UserRound className="h-8 w-8" />
                  </span>
                )}
                <span
                  aria-hidden="true"
                  className="absolute inset-0 flex items-center justify-center gap-1 bg-black/55 text-xs font-semibold text-white opacity-0 transition-opacity group-hover:opacity-100"
                >
                  ♥ {game.likes_count}
                </span>
              </span>
              <span className="block truncate px-3 py-2 text-sm font-medium text-white">
                {game.title}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
