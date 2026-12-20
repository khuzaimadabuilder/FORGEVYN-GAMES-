"use client";

import Link from "next/link";
import { ArrowLeft, Loader, UserRound } from "lucide-react";
import { useAuth } from "@/components/auth-modal";
import type { ReactNode } from "react";

/**
 * Shared chrome for /settings and its sub-pages: the sign-in gate, the back
 * bar and the page title. Keeps every settings route consistent.
 */
export function SettingsShell({
  title,
  subtitle,
  backHref = "/settings",
  backLabel = "Settings",
  children,
}: {
  title: string;
  subtitle?: string;
  backHref?: string;
  backLabel?: string;
  children: ReactNode;
}) {
  const { user, loading, openAuthModal } = useAuth();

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
          <h1 className="text-xl font-semibold text-white">Sign in for settings</h1>
          <p className="mt-2 text-sm text-slate-400">
            Manage your account privacy, messaging and security.
          </p>
          <button
            type="button"
            onClick={() => openAuthModal("Sign in to open your settings.")}
            className="mt-6 flex h-11 w-full items-center justify-center rounded-xl bg-accent text-sm font-semibold text-[#04120a] transition hover:brightness-110"
          >
            Sign in
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-2xl px-4 pb-10 pt-6 sm:px-6">
      <Link
        href={backHref}
        className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 transition-colors hover:text-accent"
      >
        <ArrowLeft className="h-4 w-4" />
        {backLabel}
      </Link>

      <h1 className="mt-4 text-2xl font-semibold tracking-tight text-white sm:text-3xl">
        {title}
      </h1>
      {subtitle && <p className="mt-1 text-sm text-slate-400">{subtitle}</p>}

      {children}
    </div>
  );
}
