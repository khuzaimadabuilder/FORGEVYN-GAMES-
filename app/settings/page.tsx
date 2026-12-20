"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  ChevronRight,
  Lock,
  MessageCircle,
  Search,
  ShieldBan,
  ShieldCheck,
  UserRound,
} from "lucide-react";
import { SettingsShell } from "@/components/settings/settings-shell";

const SECTIONS = [
  {
    href: "/settings/account",
    label: "Account",
    description: "Profile, email and sign out",
    keywords: ["account", "profile", "email", "sign out", "username", "messages"],
    icon: UserRound,
  },
  {
    href: "/settings/privacy",
    label: "Privacy",
    description: "Private or public account",
    keywords: ["privacy", "private", "public", "account privacy"],
    icon: Lock,
  },
  {
    href: "/settings/messaging",
    label: "Messaging",
    description: "Message requests, read receipts and email notifications",
    keywords: [
      "messaging",
      "message requests",
      "read receipts",
      "seen",
      "chat",
      "dm",
      "direct messages",
    ],
    icon: MessageCircle,
  },
  {
    href: "/settings/security",
    label: "Security",
    description: "Two-factor, sessions and danger zone",
    keywords: [
      "security",
      "two-factor",
      "2fa",
      "mfa",
      "authenticator",
      "totp",
      "password",
      "sessions",
      "devices",
      "sign out everywhere",
      "delete account",
      "login",
    ],
    icon: ShieldCheck,
  },
  {
    href: "/settings/blocked",
    label: "Blocked users",
    description: "People you've blocked",
    keywords: ["blocked", "block", "unblock", "users"],
    icon: ShieldBan,
  },
  {
    href: "/settings/help",
    label: "Help & legal",
    description: "Support, terms and policies",
    keywords: [
      "help",
      "legal",
      "support",
      "terms",
      "privacy policy",
      "content policy",
      "rules",
    ],
    icon: Search,
  },
] as const;

export default function SettingsPage() {
  const [query, setQuery] = useState("");

  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!term) return SECTIONS;

    return SECTIONS.filter((section) =>
      [section.label, section.description, ...section.keywords].some((keyword) =>
        keyword.toLowerCase().includes(term),
      ),
    );
  }, [query]);

  return (
    <SettingsShell
      title="Settings"
      subtitle="Your account, privacy, messaging and security."
      backHref="/"
      backLabel="Back to feed"
    >
      <div className="relative mt-5">
        <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search settings"
          aria-label="Search settings"
          className="h-11 w-full rounded-xl border border-white/[0.08] bg-white/[0.04] pl-10 pr-4 text-sm text-white placeholder:text-slate-500 focus:border-accent/50 focus:outline-none focus:ring-2 focus:ring-accent/30"
        />
      </div>

      {visible.length === 0 ? (
        <div className="mt-6 rounded-2xl border border-white/[0.08] bg-white/[0.03] p-8 text-center">
          <Search className="mx-auto h-8 w-8 text-slate-600" />
          <p className="mt-3 text-sm font-medium text-white">
            No settings match “{query.trim()}”
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Try “security”, “messages”, “block” or “help”.
          </p>
        </div>
      ) : (
        <ul className="mt-5 divide-y divide-white/[0.06] overflow-hidden rounded-2xl border border-white/[0.08] bg-white/[0.03]">
          {visible.map((section) => {
            const Icon = section.icon;
            return (
              <li key={section.href}>
                <Link
                  href={section.href}
                  className="flex items-center gap-3 px-4 py-3.5 transition-colors hover:bg-white/[0.04]"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-black/25 text-accent">
                    <Icon className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-white">
                      {section.label}
                    </span>
                    <span className="block truncate text-xs text-slate-500">
                      {section.description}
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-slate-600" />
                </Link>
              </li>
            );
          })}
        </ul>
      )}

      <p className="mt-4 text-xs text-slate-600">
        To block someone, open their profile and use the Block button.
      </p>
    </SettingsShell>
  );
}
