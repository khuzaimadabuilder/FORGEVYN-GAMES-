"use client";

import Link from "next/link";
import { SettingsShell } from "@/components/settings/settings-shell";

const LINKS = [
  { href: "/support", label: "Support" },
  { href: "/terms", label: "Terms of Service" },
  { href: "/privacy", label: "Privacy Policy" },
  { href: "/content-policy", label: "Content Policy" },
];

export default function HelpSettingsPage() {
  return (
    <SettingsShell title="Help & legal" subtitle="Support, community rules and policies.">
      <section className="mt-5 rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5">
        <h2 className="text-sm font-semibold text-white">Help & legal</h2>
        <p className="mt-1 text-xs text-slate-500">
          Support, community rules and policies.
        </p>
        <div className="mt-4 grid gap-2 sm:grid-cols-2">
          {LINKS.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="flex items-center justify-between rounded-xl border border-white/[0.06] bg-black/20 px-3.5 py-2.5 text-xs font-medium text-slate-300 transition-colors hover:border-accent/30 hover:text-accent"
            >
              {item.label}
              <span aria-hidden="true">→</span>
            </Link>
          ))}
        </div>
      </section>
    </SettingsShell>
  );
}
