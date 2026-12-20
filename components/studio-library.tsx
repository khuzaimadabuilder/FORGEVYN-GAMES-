"use client";
import { confirmDialog } from "@/components/confirm-dialog";

import { useCallback, useEffect, useState, type ChangeEvent } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Eye,
  ImagePlus,
  Loader,
  Lock,
  MoreHorizontal,
  Play,
  Rocket,
  Save,
  Search,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { supabase } from "@/lib/supabase/client";
import { useAuth } from "@/components/auth-modal";
import { useToast } from "@/components/toast";
import { formatStorage, getStorageStatus } from "@/lib/storage";
import { injectCrashBridge } from "@/lib/game-crash";
import { injectHostBridge } from "@/lib/game-host-bridge";
import {
  compressThumbnail,
  type CompressedThumbnail,
} from "@/lib/thumbnail";
import {
  GAME_CATEGORIES,
  GAME_CATEGORY_LABELS,
  isGameCategory,
} from "@/lib/games/categories";

const THUMBNAIL_BUCKET = "game-thumbnails";

type PendingSummary = {
  version: number;
  updated_at: string;
};

type LibraryGame = {
  id: string;
  title: string;
  status: "draft" | "published" | "banned";
  version: number;
  storage_bytes: number;
  thumbnail_url: string | null;
  thumbnail_path: string | null;
  game_code: string;
  hashtags: string[];
  category: string | null;
  updated_at: string;
  game_pending_updates?: PendingSummary[] | PendingSummary | null;
};

function pendingSummary(game: LibraryGame): PendingSummary | null {
  const raw = game.game_pending_updates;
  if (!raw) return null;
  return Array.isArray(raw) ? (raw[0] ?? null) : raw;
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unknown";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function errorMessage(error: { message?: string } | null, fallback: string): string {
  return error?.message ?? fallback;
}

export function StudioLibrary() {
  const { developer, refreshDeveloper } = useAuth();

  const [games, setGames] = useState<LibraryGame[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshToken, setRefreshToken] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | "published" | "draft" | "banned">(
    "all",
  );
  const [search, setSearch] = useState("");

  const refresh = useCallback(() => {
    setRefreshToken((token) => token + 1);
  }, []);

  useEffect(() => {
    const developerId = developer?.id;
    if (!developerId) return;

    let cancelled = false;

    async function load() {
      setLoading(true);
      setError(null);

      const columns =
        "id, title, status, version, storage_bytes, thumbnail_url, thumbnail_path, game_code, hashtags, category, updated_at";

      const withPending = await supabase
        .from("games")
        .select(`${columns}, game_pending_updates(version, updated_at)`)
        .eq("creator_id", developerId)
        .order("updated_at", { ascending: false });

      let data = withPending.data as LibraryGame[] | null;
      let fetchError = withPending.error;

      // The pending-updates migration may not be applied yet.
      if (fetchError && /game_pending_updates/i.test(fetchError.message ?? "")) {
        const plain = await supabase
          .from("games")
          .select(columns)
          .eq("creator_id", developerId)
          .order("updated_at", { ascending: false });

        data = plain.data as LibraryGame[] | null;
        fetchError = plain.error;
      }

      if (cancelled) return;

      if (fetchError) {
        setError(errorMessage(fetchError, "Could not load your games."));
      } else {
        setGames((data ?? []) as LibraryGame[]);
      }

      setLoading(false);
    }

    void load();

    return () => {
      cancelled = true;
    };
  }, [developer, refreshToken]);

  if (!developer) return null;

  const used = Number(developer.storage_used_bytes ?? 0);
  const limit = Number(developer.storage_limit_bytes ?? 5_368_709_120);
  const storageStatus = getStorageStatus(used, limit);

  const term = search.trim().toLowerCase();
  const visibleGames = games.filter((game) => {
    const statusOk = filter === "all" || game.status === filter;
    const searchOk = !term || game.title.toLowerCase().includes(term);
    return statusOk && searchOk;
  });

  return (
    <div className="mt-8">
      <div className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-white">Game Library</h2>
            <p className="mt-1 text-xs text-slate-400">
              Manage your games — no raw code editing here. Publishing code stays
              in MCP tools.
            </p>
          </div>
          <div className="text-right text-xs">
            <p className="text-slate-400">Storage</p>
            <p className="font-semibold text-white">
              {formatStorage(storageStatus.usedBytes)} / {formatStorage(storageStatus.limitBytes)}
            </p>
            {storageStatus.limitBytes > 0 &&
              storageStatus.usedBytes / storageStatus.limitBytes >= 0.8 && (
                <p className="mt-1 inline-flex items-center gap-1 rounded-full border border-amber-400/30 bg-amber-400/10 px-2 py-0.5 text-[10px] font-medium text-amber-200">
                  <AlertTriangle className="h-3 w-3" />
                  Near your 5 GB limit
                </p>
              )}
          </div>
        </div>

        <details className="group mt-4 rounded-xl border border-amber-400/25 bg-amber-400/10 text-xs text-amber-200">
          <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 [&::-webkit-details-marker]:hidden">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span className="flex-1 font-medium">Thumbnail rules</span>
            <span className="text-[10px] text-amber-200/70 group-open:hidden">
              Show
            </span>
            <span className="hidden text-[10px] text-amber-200/70 group-open:inline">
              Hide
            </span>
          </summary>
          <p className="px-4 pb-4 leading-5">
            Misleading thumbnails that misrepresent your game are not allowed.
            On low-effort games they forfeit ad revenue, block monetization and
            can be reported by players.
          </p>
        </details>
      </div>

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

      {!loading && games.length > 0 && (
        <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="inline-flex overflow-x-auto rounded-full border border-white/[0.08] bg-white/[0.03] p-1">
            {(
              [
                { value: "all", label: "All" },
                { value: "published", label: "Published" },
                { value: "draft", label: "Draft" },
                { value: "banned", label: "Banned" },
              ] as const
            ).map((item) => (
              <button
                key={item.value}
                type="button"
                onClick={() => setFilter(item.value)}
                aria-pressed={filter === item.value}
                className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-medium transition-all ${
                  filter === item.value
                    ? "bg-white/10 text-white"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="relative sm:ml-auto sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search your games"
              aria-label="Search your games"
              className="h-10 w-full rounded-xl border border-white/[0.08] bg-black/30 pl-9 pr-3 text-xs text-white placeholder:text-slate-500 focus:border-accent/50 focus:outline-none focus:ring-2 focus:ring-accent/30"
            />
          </div>
        </div>
      )}

      {loading ? (
        <div className="mt-6 grid gap-4 lg:grid-cols-2">
          {Array.from({ length: 2 }, (_, index) => (
            <div
              key={index}
              className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5"
            >
              <div className="skeleton-shimmer h-4 w-40 rounded" />
              <div className="skeleton-shimmer mt-2 h-3 w-56 rounded" />
              <div className="skeleton-shimmer mt-4 h-10 w-full rounded-xl" />
              <div className="skeleton-shimmer mt-2 h-10 w-full rounded-xl" />
              <div className="skeleton-shimmer mt-4 aspect-video w-full rounded-xl" />
              <div className="skeleton-shimmer mt-4 h-10 w-36 rounded-xl" />
            </div>
          ))}
        </div>
      ) : games.length === 0 ? (
        <div className="mt-8 rounded-2xl border border-white/[0.08] bg-white/[0.03] p-10 text-center">
          <p className="text-sm font-medium text-white">No games yet</p>
          <p className="mt-1 text-xs text-slate-400">
            Deploy a game through your MCP client, then publish it here.
          </p>
        </div>
      ) : visibleGames.length === 0 ? (
        <div className="mt-8 rounded-2xl border border-dashed border-white/10 p-10 text-center">
          <p className="text-sm font-medium text-white">No games match</p>
          <p className="mt-1 text-xs text-slate-400">
            Try a different filter or search.
          </p>
        </div>
      ) : (
        <div className="mt-6 grid gap-4 lg:grid-cols-2">
          {visibleGames.map((game) => (
            <LibraryGameCard
              key={`${game.id}-${game.title}-${game.updated_at}`}
              game={game}
              developerId={developer.id}
              remainingBytes={storageStatus.remainingBytes}
              onMessage={(message, isError) => {
                if (isError) setError(message);
                else setNotice(message);
                refresh();
              }}
              onRefresh={refresh}
              onQuotaChanged={refreshDeveloper}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function LibraryGameCard({
  game,
  developerId,
  remainingBytes,
  onMessage,
  onRefresh,
  onQuotaChanged,
}: {
  game: LibraryGame;
  developerId: string;
  remainingBytes: number;
  onMessage: (message: string, isError?: boolean) => void;
  onRefresh: () => void;
  onQuotaChanged: () => void;
}) {
  const { showToast } = useToast();
  const [title, setTitle] = useState(game.title);
  const [tags, setTags] = useState(game.hashtags.join(", "));
  const [category, setCategory] = useState(game.category ?? "");
  const [busy, setBusy] = useState(false);
  const [compressing, setCompressing] = useState(false);
  const [selectedThumbnail, setSelectedThumbnail] =
    useState<CompressedThumbnail | null>(null);
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [pendingPreview, setPendingPreview] = useState<string | null>(null);
  const [pendingPreviewOpen, setPendingPreviewOpen] = useState(false);

  const pending = pendingSummary(game);
  const locked = game.status === "banned";
  const published = game.status === "published";
  const hasBuild = game.game_code.trim().length > 0;

  async function openPendingPreview() {
    if (busy || locked) return;

    setBusy(true);
    const { data, error } = await supabase
      .from("game_pending_updates")
      .select("code")
      .eq("game_id", game.id)
      .maybeSingle();
    setBusy(false);

    if (error) {
      showToast(error.message, "error");
      return;
    }

    if (!data?.code) {
      showToast("That pending update is gone. Refresh the library.", "error");
      onRefresh();
      return;
    }

    setPendingPreview(data.code);
    setPendingPreviewOpen(true);
  }

  async function publishPendingUpdate() {
    if (busy || locked || !pending) return;

    if (
      !await confirmDialog(
        `Publish pending update v${pending.version} for "${game.title}"? Players will get the new build immediately.`,
      )
    ) {
      return;
    }

    setBusy(true);

    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;

      if (!token) {
        throw new Error("Your session expired. Sign in again.");
      }

      const response = await fetch("/api/studio/publish-update", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ gameId: game.id }),
      });

      const payload = (await response.json().catch(() => null)) as {
        error?: string;
      } | null;

      if (!response.ok) {
        throw new Error(payload?.error ?? "Could not publish the update.");
      }

      showToast("Pending update published.", "success");
      setPendingPreviewOpen(false);
      setPendingPreview(null);
      onQuotaChanged();
      onRefresh();
    } catch (error) {
      showToast(
        error instanceof Error ? error.message : "Could not publish the update.",
        "error",
      );
    } finally {
      setBusy(false);
    }
  }

  async function applyDraftUpdate() {
    if (busy || locked || !pending) return;

    if (
      !await confirmDialog(
        `Apply the pending update to "${game.title}"? It stays a draft until you publish it.`,
      )
    ) {
      return;
    }

    setBusy(true);
    const { error } = await supabase.rpc("library_apply_draft_update", {
      p_game_id: game.id,
    });
    setBusy(false);

    if (error) {
      showToast(error.message, "error");
    } else {
      showToast("Pending update applied to the draft.", "success");
      onQuotaChanged();
      onRefresh();
    }
  }

  async function discardPendingUpdate() {
    if (busy || locked || !pending) return;

    if (
      !await confirmDialog(
        `Discard the pending update for "${game.title}"? The live game stays exactly as it is.`,
      )
    ) {
      return;
    }

    setBusy(true);
    const { error } = await supabase.rpc("library_discard_update", {
      p_game_id: game.id,
    });
    setBusy(false);

    if (error) {
      showToast(error.message, "error");
    } else {
      showToast("Pending update discarded.", "success");
      onRefresh();
    }
  }

  async function rename() {
    const next = title.trim();
    if (!next || next.length > 120 || next === game.title) return;

    setBusy(true);
    const { error } = await supabase.rpc("library_rename_game", {
      p_game_id: game.id,
      p_title: next,
    });
    setBusy(false);

    if (error) onMessage(error.message, true);
    else onMessage("Title saved.");
  }

  async function saveTags() {
    if (busy || locked) return;

    const parsed = [
      ...new Set(
        tags
          .split(",")
          .map((tag) => tag.trim().replace(/^#/, "").toLowerCase())
          .filter(Boolean),
      ),
    ];

    if (parsed.length > 10) {
      onMessage("Use at most 10 tags.", true);
      return;
    }

    if (parsed.some((tag) => !/^[a-z0-9_]{1,24}$/.test(tag))) {
      onMessage("Tags can only use letters, numbers and underscores.", true);
      return;
    }

    setBusy(true);
    const { error } = await supabase
      .from("games")
      .update({ hashtags: parsed, category: category || null })
      .eq("id", game.id);
    setBusy(false);

    if (error) onMessage(error.message, true);
    else onMessage("Tags saved.");
  }

  async function selectThumbnail(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;

    if (!file.type.startsWith("image/")) {
      setSelectionError("Choose a PNG, JPG or WebP image.");
      setSelectedThumbnail(null);
      input.value = "";
      return;
    }

    setSelectionError(null);
    setSelectedThumbnail(null);
    setCompressing(true);

    try {
      const compressed = await compressThumbnail(file);

      if (compressed.compressedBytes > remainingBytes) {
        setSelectionError(
          `That image is ${formatStorage(compressed.compressedBytes)} after compression but only ${formatStorage(remainingBytes)} is free.`,
        );
        return;
      }

      setSelectedThumbnail(compressed);
    } catch (error) {
      setSelectionError(
        error instanceof Error
          ? error.message
          : "Could not compress that image.",
      );
    } finally {
      setCompressing(false);
      input.value = "";
    }
  }

  async function saveThumbnail() {
    if (!selectedThumbnail || busy || compressing || locked) return;

    const thumbnail = selectedThumbnail;
    setBusy(true);

    const path = `${developerId}/${game.id}/${crypto.randomUUID()}.${thumbnail.extension}`;

    const { error: uploadError } = await supabase.storage
      .from(THUMBNAIL_BUCKET)
      .upload(path, thumbnail.blob, {
        contentType: thumbnail.blob.type,
        upsert: true,
      });

    if (uploadError) {
      setBusy(false);
      onMessage(uploadError.message, true);
      return;
    }

    const publicUrl =
      supabase.storage.from(THUMBNAIL_BUCKET).getPublicUrl(path).data.publicUrl;

    const { error: rpcError } = await supabase.rpc("library_set_thumbnail", {
      p_game_id: game.id,
      p_thumbnail_url: publicUrl,
      p_thumbnail_path: path,
      p_thumbnail_bytes: thumbnail.compressedBytes,
    });

    if (rpcError) {
      await supabase.storage.from(THUMBNAIL_BUCKET).remove([path]);
      setBusy(false);
      onMessage(rpcError.message, true);
      return;
    }

    if (game.thumbnail_path && game.thumbnail_path !== path) {
      await supabase.storage.from(THUMBNAIL_BUCKET).remove([game.thumbnail_path]);
    }

    setSelectedThumbnail(null);
    setBusy(false);
    onQuotaChanged();
    onMessage(
      `Thumbnail updated (${formatStorage(thumbnail.originalBytes)} → ${formatStorage(thumbnail.compressedBytes)}).`,
    );
  }

  async function removeThumbnail() {
    if (!game.thumbnail_path || busy || locked) return;

    setBusy(true);

    const { error: rpcError } = await supabase.rpc("library_set_thumbnail", {
      p_game_id: game.id,
      p_thumbnail_url: "",
      p_thumbnail_path: "",
      p_thumbnail_bytes: 0,
    });

    if (rpcError) {
      setBusy(false);
      onMessage(rpcError.message, true);
      return;
    }

    await supabase.storage.from(THUMBNAIL_BUCKET).remove([game.thumbnail_path]);
    setBusy(false);
    onQuotaChanged();
    onMessage("Thumbnail removed. Storage quota updated.");
  }

  async function setPublished(next: boolean) {
    if (busy || locked) return;
    if (
      !next &&
      !await confirmDialog(`Unpublish "${game.title}"? It will leave the feed.`)
    ) {
      return;
    }

    setBusy(true);
    const { error } = await supabase.rpc("library_set_published", {
      p_game_id: game.id,
      p_published: next,
    });
    setBusy(false);

    if (error) onMessage(error.message, true);
    else onMessage(next ? "Game published." : "Game unpublished.");
  }

  async function removeGame() {
    if (busy || locked) return;
    if (!await confirmDialog(`Delete "${game.title}"? This cannot be undone.`)) return;

    setBusy(true);
    const { error } = await supabase.rpc("library_delete_game", {
      p_game_id: game.id,
    });

    if (error) {
      setBusy(false);
      onMessage(error.message, true);
      return;
    }

    if (game.thumbnail_path) {
      await supabase.storage.from(THUMBNAIL_BUCKET).remove([game.thumbnail_path]);
    }

    setBusy(false);
    onQuotaChanged();
    onMessage("Game deleted. Storage quota reconciled.");
  }

  return (
    <article className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="truncate text-sm font-semibold text-white">{game.title}</h3>
            <span
              className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                game.status === "published"
                  ? "border-accent/30 bg-accent/10 text-accent"
                  : game.status === "banned"
                    ? "border-rose-400/30 bg-rose-500/10 text-rose-200"
                    : "border-white/10 bg-white/5 text-slate-400"
              }`}
            >
              {game.status}
            </span>
            {pending && (
              <span className="rounded-full border border-amber-400/30 bg-amber-400/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-200">
                Pending update v{pending.version}
              </span>
            )}
            {isGameCategory(game.category) && (
              <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-300">
                {GAME_CATEGORY_LABELS[game.category]}
              </span>
            )}
          </div>
          <p className="mt-1 text-[11px] text-slate-500">
            v{game.version} · {formatStorage(game.storage_bytes)} · updated{" "}
            {formatDate(game.updated_at)}
          </p>
        </div>

        {locked && (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-400/30 bg-rose-500/10 px-2.5 py-1 text-[11px] font-medium text-rose-200">
            <Lock className="h-3.5 w-3.5" />
            Locked by moderation
          </span>
        )}
      </div>

      {pending && (
        <div className="mt-4 rounded-xl border border-amber-400/25 bg-amber-400/10 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-medium text-amber-200">
              Pending update v{pending.version}
            </p>
            <p className="text-[10px] text-amber-200/70">
              updated {formatDate(pending.updated_at)}
            </p>
          </div>
          <p className="mt-1 text-[11px] leading-5 text-amber-200/80">
            AI changes are waiting for review. The live game keeps running until
            you publish this update.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void openPendingPreview()}
              disabled={busy || !pending}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-amber-300/30 bg-amber-300/10 px-3 text-xs font-medium text-amber-100 transition hover:bg-amber-300/20 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Eye className="h-3.5 w-3.5" />
              Preview update
            </button>

            {!locked && (
              <button
                type="button"
                onClick={() => void publishPendingUpdate()}
                disabled={busy}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-amber-300 px-3 text-xs font-semibold text-[#1a1205] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Rocket className="h-3.5 w-3.5" />
                Publish update
              </button>
            )}

            {!locked && game.status === "draft" && (
              <button
                type="button"
                onClick={() => void applyDraftUpdate()}
                disabled={busy}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 text-xs font-medium text-slate-200 transition hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Check className="h-3.5 w-3.5" />
                Apply update
              </button>
            )}

            {!locked && (
              <button
                type="button"
                onClick={() => void discardPendingUpdate()}
                disabled={busy}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-rose-400/25 bg-rose-500/10 px-3 text-xs font-medium text-rose-200 transition hover:bg-rose-500/20 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Discard
              </button>
            )}
          </div>
        </div>
      )}

      <div className="mt-4 flex gap-2">
        <input
          type="text"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          maxLength={120}
          disabled={busy || locked}
          className="h-10 min-w-0 flex-1 rounded-xl border border-white/[0.08] bg-black/30 px-3 text-sm text-white disabled:opacity-50"
        />
        <button
          type="button"
          onClick={rename}
          disabled={busy || locked || !title.trim() || title.trim() === game.title}
          className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 text-xs font-medium text-slate-200 transition hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Save className="h-3.5 w-3.5" />
          Rename
        </button>
      </div>

      <div className="mt-2 flex gap-2">
        <input
          type="text"
          value={tags}
          onChange={(event) => setTags(event.target.value)}
          placeholder="Tags: arcade, runner, puzzle"
          aria-label="Game tags"
          disabled={busy || locked}
          className="h-10 min-w-0 flex-1 rounded-xl border border-white/[0.08] bg-black/30 px-3 text-sm text-white placeholder:text-slate-600 disabled:opacity-50"
        />
        <button
          type="button"
          onClick={() => void saveTags()}
          disabled={busy || locked}
          className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 text-xs font-medium text-slate-200 transition hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Save className="h-3.5 w-3.5" />
          Save tags
        </button>
      </div>

      <div className="mt-2 flex gap-2">
        <select
          value={category}
          onChange={(event) => setCategory(event.target.value)}
          aria-label="Category"
          disabled={busy || locked}
          className="h-10 min-w-0 flex-1 rounded-xl border border-white/[0.08] bg-black/30 px-3 text-xs text-white disabled:opacity-50"
        >
          <option value="">No category</option>
          {GAME_CATEGORIES.map((value) => (
            <option key={value} value={value}>
              {GAME_CATEGORY_LABELS[value]}
            </option>
          ))}
        </select>
      </div>

      <div className="mt-5">
        <p className="text-xs font-medium text-slate-300">Thumbnail</p>
        {game.thumbnail_url && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={game.thumbnail_url}
            alt={`${game.title} thumbnail`}
            className="mt-2 aspect-video w-full rounded-xl border border-white/[0.08] object-cover"
          />
        )}

        <label
          className={`mt-3 flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed px-4 py-5 text-center transition-colors ${
            locked
              ? "cursor-not-allowed border-white/[0.06] opacity-50"
              : "border-white/15 hover:border-accent/40 hover:bg-accent/5"
          }`}
        >
          <ImagePlus className="h-6 w-6 text-slate-500" />
          <span className="text-xs font-medium text-slate-300">
            {game.thumbnail_url ? "Replace thumbnail" : "Upload thumbnail"}
          </span>
          <span className="text-[11px] text-slate-500">
            PNG, JPG or WebP · compressed to WebP before upload
          </span>
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={selectThumbnail}
            disabled={locked || busy || compressing}
            className="sr-only"
          />
        </label>

        <p className="mt-2 text-[11px] text-slate-500">
          Thumbnail bytes count toward your 5 GB game storage quota.
        </p>

        {compressing && (
          <p className="mt-3 flex items-center gap-2 text-xs text-slate-400">
            <Loader className="h-3.5 w-3.5 animate-spin text-accent" />
            Compressing thumbnail…
          </p>
        )}

        {selectedThumbnail && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/25 bg-amber-400/10 p-3 text-xs text-amber-200">
            <span className="min-w-0">
              <span className="block truncate">
                {formatStorage(selectedThumbnail.originalBytes)} →{" "}
                {formatStorage(selectedThumbnail.compressedBytes)}
              </span>
              <span className="text-[10px] text-amber-200/70">
                {selectedThumbnail.width}×{selectedThumbnail.height} ·{" "}
                {selectedThumbnail.extension.toUpperCase()}
              </span>
            </span>
            <button
              type="button"
              onClick={saveThumbnail}
              disabled={busy || locked}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-amber-300 px-3 font-semibold text-[#1a1205] disabled:opacity-50"
            >
              <ImagePlus className="h-3.5 w-3.5" />
              Save thumbnail
            </button>
          </div>
        )}

        {selectionError && (
          <p className="mt-2 text-xs text-rose-300">{selectionError}</p>
        )}

        {game.thumbnail_path && !locked && (
          <button
            type="button"
            onClick={removeThumbnail}
            disabled={busy}
            className="mt-2 inline-flex h-9 items-center gap-1.5 rounded-lg border border-rose-400/25 bg-rose-500/10 px-3 text-xs font-medium text-rose-200 transition hover:bg-rose-500/20 disabled:opacity-50"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Remove thumbnail
          </button>
        )}

        <p className="mt-2 text-[11px] text-amber-200/70">
          Clickbait thumbnails on low-effort games forfeit revenue and can be
          reported by players.
        </p>
      </div>

      <div className="mt-5 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setPreviewOpen(true)}
          disabled={!hasBuild}
          title={hasBuild ? undefined : "Deploy a playable build through MCP first."}
          className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 text-xs font-medium text-slate-200 transition hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Play className="h-3.5 w-3.5" />
          Preview
        </button>

        {published ? (
          <button
            type="button"
            onClick={() => setPublished(false)}
            disabled={busy || locked}
            className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 text-xs font-medium text-slate-200 transition hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Undo2 className="h-3.5 w-3.5" />
            Unpublish
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setPublished(true)}
            disabled={busy || locked || !hasBuild}
            title={hasBuild ? undefined : "Deploy a playable build through MCP first."}
            className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-accent px-3 text-xs font-semibold text-[#04120a] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Rocket className="h-3.5 w-3.5" />
            Publish
          </button>
        )}

        <details className="relative ml-auto">
          <summary
            aria-label="More actions"
            className="flex h-10 w-10 cursor-pointer list-none items-center justify-center rounded-xl border border-white/10 bg-white/5 text-slate-300 transition-colors hover:text-white [&::-webkit-details-marker]:hidden"
          >
            <MoreHorizontal className="h-4 w-4" />
          </summary>
          <div className="animate-pop absolute bottom-12 right-0 z-20 w-40 overflow-hidden rounded-xl border border-white/10 bg-[#0b1220] shadow-2xl">
            <button
              type="button"
              onClick={removeGame}
              disabled={busy || locked}
              className="flex w-full items-center gap-2 px-3 py-2.5 text-xs font-medium text-rose-200 transition-colors hover:bg-rose-500/10 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Delete game
            </button>
          </div>
        </details>
      </div>

      {previewOpen && (
        <div
          className="animate-fade-in fixed inset-0 z-[150] flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm"
          onClick={() => setPreviewOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label={`${game.title} preview`}
        >
          <div
            className="animate-pop relative aspect-[9/16] h-[min(80dvh,calc(94vw*16/9))] overflow-hidden rounded-2xl border border-white/10 bg-black shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <iframe
              srcDoc={injectHostBridge(injectCrashBridge(game.game_code))}
              title={`${game.title} preview`}
              sandbox="allow-scripts"
              className="h-full w-full border-0"
            />
            <button
              type="button"
              onClick={() => setPreviewOpen(false)}
              aria-label="Close preview"
              className="absolute right-2 top-2 flex h-9 w-9 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur transition-colors hover:bg-white/15"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}
      {pendingPreviewOpen && pendingPreview !== null && (
        <div
          className="animate-fade-in fixed inset-0 z-[160] flex flex-col items-center justify-center gap-3 bg-black/85 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label={`${game.title} pending update preview`}
        >
          <p className="text-xs font-medium text-amber-200">
            Pending update v{pending?.version} preview
          </p>
          <div className="animate-pop relative aspect-[9/16] h-[min(72dvh,calc(90vw*16/9))] overflow-hidden rounded-2xl border border-white/10 bg-black shadow-2xl">
            <iframe
              srcDoc={injectHostBridge(injectCrashBridge(pendingPreview))}
              title={`${game.title} pending update preview`}
              sandbox="allow-scripts"
              className="h-full w-full border-0"
            />
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => void publishPendingUpdate()}
              disabled={busy || locked}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-accent px-4 text-xs font-semibold text-[#04120a] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Rocket className="h-3.5 w-3.5" />
              Publish
            </button>
            <button
              type="button"
              onClick={() => setPendingPreviewOpen(false)}
              disabled={busy}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-4 text-xs font-medium text-slate-200 transition hover:text-white disabled:opacity-40"
            >
              Go back
            </button>
          </div>
          <p className="text-[11px] text-slate-400">
            Go back keeps the pending update saved.
          </p>
        </div>
      )}
    </article>
  );
}
