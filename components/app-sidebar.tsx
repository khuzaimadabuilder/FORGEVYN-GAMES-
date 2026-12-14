"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Gamepad2,
  MessageCircle,
  Search,
  Settings,
  UserRound,
  Wrench,
} from "lucide-react";
import { useAuth } from "@/components/auth-modal";
import { supabase } from "@/lib/supabase/client";

type NavItem = {
  href: string;
  label: string;
  icon: React.ReactNode;
  avatar?: boolean;
  match: (pathname: string) => boolean;
};

export function AppSidebar() {
  const pathname = usePathname();
  const { user, developer } = useAuth();
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!user) {
      queueMicrotask(() => setAvatarUrl(null));
      return;
    }

    let cancelled = false;

    queueMicrotask(async () => {
      const { data } = await supabase
        .from("profiles")
        .select("avatar_url")
        .eq("id", user.id)
        .maybeSingle();

      if (!cancelled && typeof data?.avatar_url === "string") {
        setAvatarUrl(data.avatar_url);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [user]);

  const items: NavItem[] = [
    {
      href: "/",
      label: "Feed",
      icon: <Gamepad2 className="h-5 w-5" />,
      match: (path) => path === "/",
    },
    {
      href: "/search",
      label: "Search",
      icon: <Search className="h-5 w-5" />,
      match: (path) => path.startsWith("/search"),
    },
    {
      href: "/messages",
      label: "Messages",
      icon: <MessageCircle className="h-5 w-5" />,
      match: (path) => path.startsWith("/messages"),
    },
    ...(developer
      ? [
          {
            href: "/studio",
            label: "Studio",
            icon: <Wrench className="h-5 w-5" />,
            match: (path: string) =>
              path.startsWith("/studio") || path.startsWith("/developer"),
          },
        ]
      : []),
    {
      href: "/profile",
      label: "Profile",
      icon: avatarUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={avatarUrl}
          alt=""
          className="h-6 w-6 rounded-full object-cover ring-1 ring-white/20"
        />
      ) : (
        <UserRound className="h-5 w-5" />
      ),
      avatar: true,
      match: (path) => path.startsWith("/profile"),
    },
    {
      href: "/settings",
      label: "Settings",
      icon: <Settings className="h-5 w-5" />,
      match: (path) => path.startsWith("/settings"),
    },
  ];

  function itemClass(active: boolean): string {
    return `group relative flex h-11 w-11 items-center justify-center rounded-xl transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 ${
      active
        ? "bg-accent/15 text-accent"
        : "text-slate-400 hover:bg-white/[0.06] hover:text-white"
    }`;
  }

  return (
    <>
      {/* Desktop / tablet icon rail */}
      <aside
        aria-label="Sidebar"
        className="sticky top-0 hidden h-dvh w-16 shrink-0 flex-col items-center gap-2 border-r border-white/[0.06] bg-background/80 py-4 sm:flex"
      >
        <Link
          href="/"
          aria-label="ForgeVyn home"
          className="mb-2 flex h-10 w-10 items-center justify-center rounded-xl border border-accent/30 bg-accent/10"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/brand/forgevyn-mark.svg"
            alt=""
            className="h-6 w-6"
            aria-hidden="true"
          />
        </Link>

        <nav className="flex flex-1 flex-col items-center gap-1.5">
          {items.map((item) => {
            const active = item.match(pathname);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-label={item.label}
                title={item.label}
                aria-current={active ? "page" : undefined}
                className={itemClass(active)}
              >
                {item.icon}
                <span className="pointer-events-none absolute left-full z-50 ml-2 whitespace-nowrap rounded-lg border border-white/10 bg-[#0b1220] px-2.5 py-1 text-xs font-medium text-white opacity-0 shadow-xl transition-opacity group-hover:opacity-100">
                  {item.label}
                </span>
              </Link>
            );
          })}
        </nav>
      </aside>

      {/* Mobile bottom icon bar */}
      <nav
        aria-label="Main"
        className="fixed inset-x-0 bottom-0 z-50 flex h-16 items-center justify-around border-t border-white/[0.06] bg-background/95 px-1 backdrop-blur-xl sm:hidden"
      >
        {items.map((item) => {
          const active = item.match(pathname);
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-label={item.label}
              title={item.label}
              aria-current={active ? "page" : undefined}
              className={`flex h-11 w-11 items-center justify-center rounded-xl transition-colors ${
                active
                  ? "bg-accent/15 text-accent"
                  : "text-slate-400 hover:bg-white/[0.06] hover:text-white"
              }`}
            >
              {item.icon}
            </Link>
          );
        })}
      </nav>
    </>
  );
}
