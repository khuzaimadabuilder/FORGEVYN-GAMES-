"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  CheckCircle2,
  ImagePlus,
  Loader,
  Save,
  UserRound,
} from "lucide-react";
import { useAuth } from "@/components/auth-modal";
import {
  getProfileById,
  getSocialState,
  updateOwnProfile,
  uploadAvatar,
  type ProfileRow,
  type SocialState,
} from "@/lib/social/client";

const BIO_MAX = 160;
const USERNAME_RE = /^[A-Za-z0-9_]{3,30}$/;

const INPUT_CLASS =
  "mt-1.5 w-full rounded-xl border border-white/[0.08] bg-black/30 px-4 py-3 text-sm text-white placeholder:text-slate-600 focus:border-accent/50 focus:outline-none focus:ring-2 focus:ring-accent/30";

export default function ProfileSettingsPage() {
  const { user, loading, developer, openAuthModal } = useAuth();

  const [profile, setProfile] = useState<ProfileRow | null>(null);
  const [displayName, setDisplayName] = useState("");
  const [username, setUsername] = useState("");
  const [bio, setBio] = useState("");
  const [social, setSocial] = useState<SocialState | null>(null);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!user) return;

    const [row, counts] = await Promise.all([
      getProfileById(user.id),
      getSocialState(user.id),
    ]);

    setProfile(row);
    setDisplayName(row?.display_name ?? "");
    setUsername(row?.username ?? "");
    setBio(row?.bio ?? "");
    setSocial(counts);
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
          <h1 className="text-xl font-semibold text-white">
            Sign in to edit your profile
          </h1>
          <p className="mt-2 text-sm text-slate-400">
            Your profile is how other players find and click you.
          </p>
          <button
            type="button"
            onClick={() => openAuthModal("Sign in to edit your profile.")}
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
        `Avatar updated (${result.originalBytes} → ${result.compressedBytes} bytes).`,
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
    setNotice("Profile saved.");
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-4 pb-16 pt-8 sm:px-6">
      <Link
        href="/"
        className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 transition-colors hover:text-accent"
      >
        <ArrowLeft className="h-4 w-4" />
        Back to feed
      </Link>

      <div className="mt-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-white sm:text-3xl">
            Your profile
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Your public identity on ForgeVyn.
          </p>
        </div>
        {profile && (
          <Link
            href={`/profile/${profile.username}`}
            className="rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs font-medium text-slate-300 transition-colors hover:text-accent"
          >
            View public profile
          </Link>
        )}
      </div>

      <div className="mt-6 rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5">
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-white/10 bg-black/30 text-slate-500">
            {profile?.avatar_url ? (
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

          <div className="min-w-0 flex-1">
            <p className="flex flex-wrap items-center gap-2 text-lg font-semibold text-white">
              {profile?.display_name ?? "Your name"}
              {developer && (
                <span
                  title={`Developer account · ${developer.team_name}`}
                  className="rounded-md border border-accent/30 bg-accent/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-accent"
                >
                  Dev
                </span>
              )}
            </p>
            <p className="truncate text-sm text-slate-400">
              @{profile?.username ?? "username"}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {social?.clickCount ?? 0} clicked · {social?.clickedByCount ?? 0}{" "}
              clicking you
            </p>
          </div>

          <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs font-medium text-slate-200 transition-colors hover:border-accent/40 hover:text-accent">
            <ImagePlus className="h-4 w-4" />
            {uploading ? "Compressing…" : "Change picture"}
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
        </div>
        <p className="mt-3 text-xs text-slate-500">
          JPG, PNG or WebP up to 8 MB. Compressed and cropped to 512×512 before
          upload.
        </p>
      </div>

      <form
        onSubmit={handleSubmit}
        className="mt-4 rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5"
      >
        <div className="grid gap-4 sm:grid-cols-2">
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

        {error && (
          <p className="mt-4 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
            {error}
          </p>
        )}

        {notice && (
          <p className="mt-4 flex items-center gap-2 rounded-xl border border-accent/30 bg-accent/10 p-3 text-xs text-accent">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {notice}
          </p>
        )}

        <button
          type="submit"
          disabled={busy || uploading || !profile}
          className="mt-5 flex h-11 items-center justify-center gap-2 rounded-xl bg-accent px-5 text-sm font-semibold text-[#04120a] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy ? <Loader className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
          Save profile
        </button>
      </form>

      <div className="mt-4 flex items-center justify-between rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5">
        <div>
          <p className="text-sm font-medium text-white">Direct messages</p>
          <p className="mt-1 text-xs text-slate-500">
            Available with players you have clicked both ways.
          </p>
        </div>
        <Link
          href="/messages"
          className="rounded-xl border border-accent/30 bg-accent/10 px-3 py-2 text-xs font-medium text-accent transition-colors hover:bg-accent/15"
        >
          Open messages
        </Link>
      </div>

      <p className="mt-3 text-xs text-slate-600">
        Storage note: avatars live in a public bucket. Do not upload private
        images.
      </p>
    </div>
  );
}
