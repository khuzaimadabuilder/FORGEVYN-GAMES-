"use client";

import { useCallback, useEffect, useState } from "react";
import { confirmDialog } from "@/components/confirm-dialog";
import { ShieldBan, UserRound } from "lucide-react";
import { useAuth } from "@/components/auth-modal";
import { SettingsShell } from "@/components/settings/settings-shell";
import { listBlockedUsers, unblockUser, type BlockedProfile } from "@/lib/social/client";

export default function BlockedUsersSettingsPage() {
  const { user } = useAuth();
  const [blocked, setBlocked] = useState<BlockedProfile[]>([]);
  const [blockedFilter, setBlockedFilter] = useState("");
  const [unblocking, setUnblocking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!user) return;
    setBlocked(await listBlockedUsers(user.id));
  }, [user]);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

  const blockedTerm = blockedFilter.trim().toLowerCase();
  const filteredBlocked = blockedTerm
    ? blocked.filter(
        (item) =>
          item.username.toLowerCase().includes(blockedTerm) ||
          (item.display_name ?? "").toLowerCase().includes(blockedTerm),
      )
    : blocked;

  async function handleUnblock(id: string) {
    if (unblocking) return;

    const target = blocked.find((item) => item.id === id);
    if (
      !await confirmDialog(
        `Unblock @${target?.username ?? "this player"}? They will be able to click and message you again.`,
      )
    ) {
      return;
    }

    setUnblocking(id);
    setError(null);

    const result = await unblockUser(id);
    if (result) {
      setError(result);
    } else {
      setBlocked((current) => current.filter((item) => item.id !== id));
    }

    setUnblocking(null);
  }

  return (
    <SettingsShell
      title="Blocked users"
      subtitle="People who can't click, message or interact with you."
    >
      {error && (
        <p className="mt-4 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
          {error}
        </p>
      )}

      <section className="mt-5 rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
          <ShieldBan className="h-4 w-4 text-rose-300" />
          Blocked users
        </h2>
        <p className="mt-1 text-xs text-slate-500">
          Blocked users cannot click, message or interact with you.
        </p>

        {blocked.length > 0 && (
          <input
            value={blockedFilter}
            onChange={(event) => setBlockedFilter(event.target.value)}
            placeholder="Search blocked users"
            aria-label="Search blocked users"
            className="mt-4 h-10 w-full rounded-xl border border-white/[0.08] bg-black/30 px-3 text-xs text-white placeholder:text-slate-500 focus:border-accent/50 focus:outline-none focus:ring-2 focus:ring-accent/30"
          />
        )}

        {blocked.length === 0 ? (
          <p className="mt-4 text-sm text-slate-500">You haven&apos;t blocked anyone.</p>
        ) : filteredBlocked.length === 0 ? (
          <p className="mt-4 text-sm text-slate-500">No blocked users match.</p>
        ) : (
          <ul className="mt-4 divide-y divide-white/[0.06]">
            {filteredBlocked.map((item) => (
              <li key={item.id} className="flex items-center gap-3 py-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/10 bg-black/30 text-slate-500">
                  {item.avatar_url ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={item.avatar_url} alt="" className="h-full w-full object-cover" />
                  ) : (
                    <UserRound className="h-4 w-4" />
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-white">
                    {item.display_name ?? item.username}
                  </span>
                  <span className="block truncate text-xs text-slate-500">
                    @{item.username}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => void handleUnblock(item.id)}
                  disabled={unblocking === item.id}
                  className="rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:text-accent disabled:opacity-50"
                >
                  {unblocking === item.id ? "Unblocking…" : "Unblock"}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </SettingsShell>
  );
}
