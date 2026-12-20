"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { LogOut, MessageCircle, UserRound } from "lucide-react";
import { useAuth } from "@/components/auth-modal";
import { SettingsShell } from "@/components/settings/settings-shell";

export default function AccountSettingsPage() {
  const { user, signOut } = useAuth();
  const router = useRouter();

  return (
    <SettingsShell title="Account" subtitle="Your profile, email and sign out.">
      <section className="mt-5 rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5">
        <h2 className="text-sm font-semibold text-white">Account</h2>
        <p className="mt-1 text-xs text-slate-500">
          Signed in as {user?.email ?? "your ForgeVyn account"}.
        </p>

        <div className="mt-4 flex flex-wrap gap-2">
          <Link
            href="/profile"
            className="inline-flex h-10 items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3.5 text-sm font-medium text-slate-200 transition-colors hover:text-accent"
          >
            <UserRound className="h-4 w-4" />
            Edit profile
          </Link>
          <Link
            href="/messages"
            className="inline-flex h-10 items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3.5 text-sm font-medium text-slate-200 transition-colors hover:text-accent"
          >
            <MessageCircle className="h-4 w-4" />
            Messages
          </Link>
          <button
            type="button"
            onClick={async () => {
              await signOut();
              router.push("/");
            }}
            className="inline-flex h-10 items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3.5 text-sm font-medium text-slate-200 transition-colors hover:text-rose-300"
          >
            <LogOut className="h-4 w-4" />
            Sign out
          </button>
        </div>
      </section>
    </SettingsShell>
  );
}
