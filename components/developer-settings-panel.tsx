"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import {
  CheckCircle2,
  Code2,
  HardDrive,
  Loader,
  Save,
  Sparkles,
} from "lucide-react";
import { supabase } from "@/lib/supabase/client";
import { useAuth, type DeveloperProfile } from "@/components/auth-modal";
import { McpTokenManager } from "@/components/mcp-token-manager";
import { formatStorage } from "@/lib/storage";

const BIO_MAX = 160;

const INPUT_CLASS =
  "mt-1.5 w-full rounded-xl border border-white/[0.08] bg-black/30 px-4 py-3 text-sm text-white placeholder:text-slate-600 focus:border-accent/50 focus:outline-none focus:ring-2 focus:ring-accent/30";

const TIER_LABELS: Record<string, string> = {
  free: "Free",
  tier100: "Tier 100",
  tier500: "Tier 500",
  tier1000: "Tier 1000",
};

export function DeveloperSettingsPanel({
  developer,
}: {
  developer: DeveloperProfile;
}) {
  const { refreshDeveloper } = useAuth();
  const router = useRouter();

  const [developerName, setDeveloperName] = useState(developer.developer_name);
  const [teamName, setTeamName] = useState(developer.team_name);
  const [bio, setBio] = useState(developer.bio);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const used = Number(developer.storage_used_bytes ?? 0);
  const limit = Number(developer.storage_limit_bytes ?? 0);
  const tierLabel = TIER_LABELS[developer.tier] ?? developer.tier;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;

    const name = developerName.trim();
    const team = teamName.trim();
    const shortBio = bio.trim();

    if (name.length < 2 || name.length > 60) {
      setError("Developer name must be between 2 and 60 characters.");
      return;
    }

    if (team.length < 2 || team.length > 60) {
      setError("Team or studio name must be between 2 and 60 characters.");
      return;
    }

    if (shortBio.length > BIO_MAX) {
      setError(`Bio must be ${BIO_MAX} characters or fewer.`);
      return;
    }

    setBusy(true);
    setError(null);
    setNotice(null);

    const { error: updateError } = await supabase
      .from("developer_profiles")
      .update({
        developer_name: name,
        team_name: team,
        bio: shortBio,
      })
      .eq("id", developer.id);

    setBusy(false);

    if (updateError) {
      if (updateError.code === "23505") {
        setError("That developer name is already taken — pick another one.");
      } else if (updateError.code === "42501") {
        setError("You don't have permission to update this developer account.");
      } else {
        setError(updateError.message);
      }
      return;
    }

    setNotice("Developer profile saved.");
    refreshDeveloper();
    router.refresh();
  }

  return (
    <div className="mt-8 space-y-6">
      <section>
        <h2 className="text-sm font-semibold text-white">Storage & quota</h2>
        <p className="mt-1 text-xs text-slate-500">
          Your developer account, plan and 5 GB storage limit.
        </p>
        <div className="mt-3 grid gap-4 sm:grid-cols-3">
        <div className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-4">
          <p className="text-xs text-slate-400">Developer</p>
          <p className="mt-1 truncate text-lg font-semibold text-white">
            {developer.developer_name}
          </p>
          <p className="mt-1 truncate text-xs text-slate-500">
            @{developer.username}
          </p>
        </div>
        <div className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-4">
          <p className="text-xs text-slate-400">Tier</p>
          <p className="mt-1 text-lg font-semibold text-white">{tierLabel}</p>
          <p className="mt-1 text-xs text-slate-500">Account plan</p>
        </div>
        <div className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-4">
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <HardDrive className="h-3.5 w-3.5" />
            Storage
          </div>
          <p className="mt-1 text-lg font-semibold text-white">
            {formatStorage(used)} / {formatStorage(limit)}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {formatStorage(Math.max(limit - used, 0))} remaining
          </p>
        </div>
        </div>
      </section>

      <form
        onSubmit={handleSubmit}
        className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5"
      >
        <div className="flex items-center gap-2 text-sm font-medium text-white">
          <Code2 className="h-4 w-4 text-accent" />
          Public developer profile
        </div>
        <p className="mt-1 text-xs text-slate-500">
          This name and team appear on the games you publish.
        </p>

        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className="text-xs text-slate-400">Developer name</span>
            <input
              type="text"
              value={developerName}
              onChange={(event) => setDeveloperName(event.target.value)}
              maxLength={60}
              className={INPUT_CLASS}
            />
          </label>
          <label className="block">
            <span className="text-xs text-slate-400">Team or studio</span>
            <input
              type="text"
              value={teamName}
              onChange={(event) => setTeamName(event.target.value)}
              maxLength={60}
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
            placeholder="Tell players what you build."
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
          disabled={busy}
          className="mt-5 flex h-11 items-center justify-center gap-2 rounded-xl bg-accent px-5 text-sm font-semibold text-[#04120a] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy ? (
            <Loader className="h-4 w-4 animate-spin" />
          ) : (
            <Save className="h-4 w-4" />
          )}
          Save changes
        </button>
      </form>

      <section>
        <h2 className="text-sm font-semibold text-white">MCP access</h2>
        <p className="mt-1 text-xs text-slate-500">
          Personal tokens for connecting AI clients to ForgeVyn.
        </p>
        <McpTokenManager developerId={developer.id} />
      </section>

      <p className="flex items-center gap-1.5 text-[11px] text-slate-500">
        <Sparkles className="h-3 w-3 text-accent" />
        5 GB storage quota is enforced in Supabase for games, thumbnails and
        assets.
      </p>
    </div>
  );
}
