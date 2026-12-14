"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAuth } from "@/components/auth-modal";

/**
 * Main navigation with real permission gating.
 *
 * - Feed is public.
 * - Studio is a developer-only feature.
 * - Signed-in non-developers get a clear path to create a developer profile.
 */
export function SiteNav() {
  const pathname = usePathname();
  const { user, loading, developer, developerLoading } = useAuth();

  const isLoading = loading || (Boolean(user) && developerLoading);

  const links = [
    { href: "/", label: "Feed" },
    ...(user
      ? [
          { href: "/messages", label: "Messages" },
          { href: "/profile", label: "Profile" },
        ]
      : []),
    ...(developer ? [{ href: "/studio", label: "Studio" }] : []),
  ];

  return (
    <nav aria-label="Main" className="flex items-center gap-0.5 sm:gap-1">
      {links.map((link) => {
        const active =
          pathname === link.href ||
          (link.href !== "/" && pathname.startsWith(`${link.href}/`));
        return (
          <Link
            key={link.href}
            href={link.href}
            aria-current={active ? "page" : undefined}
            className={`rounded-lg px-2 py-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 sm:px-3 sm:text-sm ${
              active
                ? "bg-white/[0.06] text-white"
                : "text-slate-400 hover:bg-white/5 hover:text-white"
            }`}
          >
            {link.label}
          </Link>
        );
      })}

      {!isLoading && user && !developer && (
        <Link
          href="/developer/register"
          className="rounded-lg px-2 py-2 text-xs font-medium text-accent transition-colors hover:bg-accent/10 sm:px-3 sm:text-sm"
        >
          Become a developer
        </Link>
      )}
    </nav>
  );
}
