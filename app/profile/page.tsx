"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import {
  CheckCircle2,
  Gamepad2,
  Heart,
  ImagePlus,
  Loader,
  Pencil,
  Save,
  Share2,
  UserRound,
  X,
} from "lucide-react";
import { supabase } from "@/lib/supabase/client";
import { useAuth } from "@/components/auth-modal";
import { ClickStats } from "@/components/click-stats";
import { ProfileCompleteness } from "@/components/profile-completeness";
import { useToast } from "@/components/toast";
import {
  getProfileById,
  updateOwnProfile,
  uploadAvatar,
  type ProfileRow,
} from "@/lib/social/client";

const BIO_MAX = 160;
const USERNAME_RE = /^[A-Za-z0-9_]{3,30}$/;

const INPUT_CLASS =
  "mt-1.5 w-full rounded-xl border border-white/[0.08] bg-black/30 px-4 py-3 text-sm text-white placeholder:text-slate-600 focus:border-accent/50 focus:outline-none focus:ring-2 focus:ring-accent/30";

type ProfileGame = {
  id: string;
  title: string;
  thumbnail_url: string | null;
  likes_count: number;
};

export default function ProfilePage() {
  const { user, loading, developer, openAuthModal } = useAuth();
  const { showToast } = useToast();

  const [profile, setProfile] = useState<ProfileRow | null>(null);
  const [displayName, setDisplayName] = useState("");
  const [username, setUsername] = useState("");
  const [bio, setBio] = useState("");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [tab, setTab] = useState<"posted" | "saved">("posted");
  const [postedGames, setPostedGames] = useState<ProfileGame[]>([]);
  const [savedGames, setSavedGames] = useState<ProfileGame[]>([]);
  const [clicksGiven, setClicksGiven] = useState(0);

  const load = useCallback(async () => {
    if (!user) return;

    const [row, postedResult, savedResult, clickResult] = await Promise.all([
      getProfileById(user.id),
      supabase
        .from("games")
        .select("id, title, thumbnail_url, likes_count")
        .eq("creator_id", user.id)
        .eq("status", "published")
        .order("created_at", { ascending: false })
        .limit(60),
      supabase
        .from("saved_games")
        .select("game_id")
        .eq("user_id", user.id)
        .order("created_at", { ascending: false })
        .limit(60),
      supabase
        .from("user_clicks")
        .select("*", { count: "exact", head: true })
        .eq("follower_id", user.id),
    ]);

    setProfile(row);
    setClicksGiven(clickResult.count ?? 0);
    setDisplayName(row?.display_name ?? "");
    setUsername(row?.username ?? "");
    setBio(row?.bio ?? "");
    setPostedGames((postedResult.data ?? []) as ProfileGame[]);

    const savedIds = (savedResult.data ?? []).map(
      (item) => item.game_id as string,
    );

    if (savedIds.length === 0) {
      setSavedGames([]);
      return;
    }

    const savedGamesResult = await supabase
      .from("games")
      .select("id, title, thumbnail_url, likes_count")
      .in("id", savedIds);

    const byId = new Map(
      ((savedGamesResult.data ?? []) as ProfileGame[]).map((game) => [
        game.id,
        game,
      ]),
    );

    setSavedGames(savedIds.flatMap((id) => byId.get(id) ?? []));
  }, [user]);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center py-24">
        <Loader className="h-6 w-6 animate-spin text-accent" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="flex flex-1 items-center justify-center px-4 pb-16">
        <div className="w-full max-w-md rounded-2xl border border-white/[0.06] bg-white/[0.03] p-8 text-center">
          <span className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl border border-accent/30 bg-accent/10 text-accent">
            <UserRound className="h-6 w-6" />
          </span>
          <h1 className="text-xl font-semibold text-white">Your profile</h1>
          <p className="mt-2 text-sm text-slate-400">
            Sign in to see your games, saved games and Click connections.
          </p>
          <button
            type="button"
            onClick={() => openAuthModal("Sign in to open your profile.")}
            className="mt-6 flex h-11 w-full items-center justify-center rounded-xl bg-accent text-sm font-semibold text-[#04120a] transition hover:brightness-110"
          >
            Sign in
          </button>
        </div>
      </div>
    );
  }

  async function handleAvatar(file: File) {
    setUploading(true);
    setError(null);
    setNotice(null);

    try {
      const result = await uploadAvatar(user!.id, file);
      setProfile((current) =>
        current ? { ...current, avatar_url: result.url } : current,
      );
      setNotice(
        `Photo updated (${result.originalBytes} → ${result.compressedBytes} bytes).`,
      );
    } catch (uploadError) {
      setError(
        uploadError instanceof Error
          ? uploadError.message
          : "Could not upload that picture.",
      );
    } finally {
      setUploading(false);
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;

    const nextUsername = username.trim();
    const nextName = displayName.trim();
    const nextBio = bio.trim();

    if (!USERNAME_RE.test(nextUsername)) {
      setError("Username must be 3-30 letters, numbers or underscores.");
      return;
    }

    if (nextName.length < 1 || nextName.length > 60) {
      setError("Display name must be 1-60 characters.");
      return;
    }

    if (nextBio.length > BIO_MAX) {
      setError(`Bio must be ${BIO_MAX} characters or fewer.`);
      return;
    }

    setBusy(true);
    setError(null);
    setNotice(null);

    const updateError = await updateOwnProfile({
      userId: user!.id,
      username: nextUsername,
      displayName: nextName,
      bio: nextBio,
    });

    setBusy(false);

    if (updateError) {
      setError(updateError);
      return;
    }

    setProfile((current) =>
      current
        ? {
            ...current,
            username: nextUsername,
            display_name: nextName,
            bio: nextBio,
          }
        : current,
    );
    setEditing(false);
    setNotice("Profile saved.");
  }

  async function shareProfile() {
    if (!profile) return;

    const url = `${window.location.origin}/profile/${profile.username}`;

    try {
      if (navigator.share) {
        await navigator.share({
          title: `${profile.display_name ?? profile.username} on ForgeVyn`,
          url,
        });
      } else {
        await navigator.clipboard.writeText(url);
        showToast("Profile link copied.", "success");
      }
    } catch {
      // User cancelled the share sheet.
    }
  }

  const games = tab === "posted" ? postedGames : savedGames;

  return (
    <div className="mx-auto w-full max-w-3xl px-4 pb-16 pt-6 sm:px-6">
      <section className="rounded-3xl border border-white/[0.08] bg-white/[0.025] p-5 sm:p-6">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-start">
          <div className="flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/10 bg-black/30 text-slate-500 sm:h-28 sm:w-28">
            {profile?.avatar_url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={profile.avatar_url}
                alt=""
                className="h-full w-full object-cover"
              />
            ) : (
              <UserRound className="h-10 w-10" />
            )}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-semibold text-white">
                {profile?.display_name ?? "Your profile"}
              </h1>
              {developer && (
                <span
                  title={`Developer account · ${developer.team_name}`}
                  className="rounded-md border border-accent/30 bg-accent/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-accent"
                >
                  Dev
                </span>
              )}
              {developer?.is_founding_dev && (
                <span
                  title="One of the first 100 ForgeVyn developers"
                  className="rounded-md border border-amber-400/40 bg-amber-400/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-200"
                >
                  Founding Dev #{developer.founding_dev_number}
                </span>
              )}
              <div className="ml-auto flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void shareProfile()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 text-xs font-medium text-slate-200 transition-colors hover:text-accent"
                >
                  <Share2 className="h-3.5 w-3.5" />
                  Share
                </button>
                <button
                  id="edit-profile"
                  type="button"
                  onClick={() => setEditing((value) => !value)}
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 text-xs font-medium text-slate-200 transition-colors hover:text-accent"
                >
                  {editing ? (
                    <X className="h-3.5 w-3.5" />
                  ) : (
                    <Pencil className="h-3.5 w-3.5" />
                  )}
                  {editing ? "Cancel" : "Edit Profile"}
                </button>
              </div>
            </div>

            <p className="mt-0.5 text-sm text-slate-400">
              @{profile?.username ?? "username"}
            </p>

            <div className="mt-4">
              <ClickStats userId={user.id} />
            </div>

            <p className="mt-3 max-w-md whitespace-pre-wrap text-sm leading-6 text-slate-300">
              {profile?.bio || "No bio yet."}
            </p>
          </div>
        </div>

        {notice && (
          <p className="mt-4 flex items-center gap-2 rounded-xl border border-accent/30 bg-accent/10 p-3 text-xs text-accent">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {notice}
          </p>
        )}

        {error && (
          <p className="mt-4 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
            {error}
          </p>
        )}

        {editing && (
          <form
            onSubmit={handleSubmit}
            className="mt-5 rounded-2xl border border-white/[0.08] bg-black/20 p-4"
          >
            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs font-medium text-slate-200 transition-colors hover:border-accent/40 hover:text-accent">
                <ImagePlus className="h-4 w-4" />
                {uploading ? "Compressing…" : "Change photo"}
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="hidden"
                  disabled={uploading}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) void handleAvatar(file);
                    event.target.value = "";
                  }}
                />
              </label>
              <span className="text-[11px] text-slate-500">
                JPG, PNG or WebP · compressed to 512×512
              </span>
            </div>

            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <label className="block">
                <span className="text-xs text-slate-400">Display name</span>
                <input
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                  maxLength={60}
                  className={INPUT_CLASS}
                />
              </label>
              <label className="block">
                <span className="text-xs text-slate-400">Username</span>
                <input
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  maxLength={30}
                  className={INPUT_CLASS}
                />
              </label>
            </div>

            <label className="mt-4 block">
              <span className="text-xs text-slate-400">Bio</span>
              <textarea
                value={bio}
                onChange={(event) => setBio(event.target.value)}
                maxLength={BIO_MAX}
                rows={3}
                placeholder="Tell the ForgeVyn community what you build."
                className={`resize-none ${INPUT_CLASS}`}
              />
              <span className="mt-1 block text-right text-xs text-slate-500">
                {bio.length}/{BIO_MAX}
              </span>
            </label>

            <button
              type="submit"
              disabled={busy || uploading || !profile}
              className="mt-4 flex h-11 items-center justify-center gap-2 rounded-xl bg-accent px-5 text-sm font-semibold text-[#04120a] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? (
                <Loader className="h-4 w-4 animate-spin" />
              ) : (
                <Save className="h-4 w-4" />
              )}
              Save profile
            </button>
          </form>
        )}
      </section>

      <ProfileCompleteness
        storageKey={`forgevyn:profile-checklist:${user.id}`}
        items={[
          {
            label: "Add a profile picture",
            done: Boolean(profile?.avatar_url),
            href: "#edit-profile",
          },
          {
            label: "Set a display name",
            done: Boolean(profile?.display_name?.trim()),
            href: "#edit-profile",
          },
          {
            label: "Write a short bio",
            done: Boolean(profile?.bio?.trim()),
            href: "#edit-profile",
          },
          {
            label: "Save a game",
            done: savedGames.length > 0,
          },
          {
            label: "Click a creator",
            done: clicksGiven > 0,
          },
          ...(developer
            ? [
                {
                  label: "Publish a game",
                  done: postedGames.length > 0,
                },
              ]
            : []),
        ]}
      />

      <div className="sticky top-0 z-30 -mx-4 mt-5 flex gap-2 border-b border-white/[0.06] bg-background/90 px-4 backdrop-blur sm:mx-0 sm:px-0">
        {(
          [
            { value: "posted", label: "Posted Games", count: postedGames.length },
            { value: "saved", label: "Saved", count: savedGames.length },
          ] as const
        ).map((item) => (
          <button
            key={item.value}
            type="button"
            onClick={() => setTab(item.value)}
            aria-pressed={tab === item.value}
            className={`-mb-px border-b-2 px-4 py-3 text-sm font-medium transition-colors ${
              tab === item.value
                ? "border-accent text-white"
                : "border-transparent text-slate-500 hover:text-slate-300"
            }`}
          >
            {item.label}
            <span className="ml-1.5 text-xs text-slate-500">{item.count}</span>
          </button>
        ))}
      </div>

      {games.length === 0 ? (
        <div className="mt-8 rounded-2xl border border-dashed border-white/10 p-10 text-center">
          <Gamepad2 className="mx-auto h-8 w-8 text-slate-600" />
          <p className="mt-3 text-sm font-medium text-white">
            {tab === "posted" ? "No posted games yet" : "Nothing saved yet"}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {tab === "posted"
              ? "Publish a game through Studio to show it here."
              : "Save games from the feed to find them here."}
          </p>
        </div>
      ) : (
        <ul className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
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
                  <span
                    aria-hidden="true"
                    className="absolute inset-0 flex items-center justify-center gap-1 bg-black/55 text-xs font-semibold text-white opacity-0 transition-opacity group-hover:opacity-100"
                  >
                    <Heart className="h-4 w-4 fill-current text-rose-400" />
                    {game.likes_count}
                  </span>
                </span>
                <span className="block truncate px-3 py-2 text-sm font-medium text-white">
                  {game.title}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
