"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Bell,
  Gamepad2,
  LogIn,
  MessageCircle,
  Search,
  Settings,
  ShieldCheck,
  UserRound,
  Wrench,
} from "lucide-react";
import { useAuth } from "@/components/auth-modal";
import { supabase } from "@/lib/supabase/client";

type NavItem = {
  href: string;
  label: string;
  icon: React.ReactNode;
  badge?: number;
  match: (pathname: string) => boolean;
};

export function AppSidebar() {
  const pathname = usePathname();
  const { user, openAuthModal } = useAuth();
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [isModerator, setIsModerator] = useState(false);
  const [unread, setUnread] = useState(0);

  useEffect(() => {
    if (!user) {
      queueMicrotask(() => {
        setAvatarUrl(null);
        setIsModerator(false);
        setUnread(0);
      });
      return;
    }

    let cancelled = false;

    queueMicrotask(async () => {
      const [profileResult, moderatorResult, unreadResult] = await Promise.all([
        supabase
          .from("profiles")
          .select("avatar_url")
          .eq("id", user.id)
          .maybeSingle(),
        supabase.rpc("is_moderator"),
        supabase
          .from("notifications")
          .select("id", { count: "exact", head: true })
          .eq("user_id", user.id)
          .is("read_at", null),
      ]);

      if (cancelled) return;

      setAvatarUrl(
        typeof profileResult.data?.avatar_url === "string"
          ? profileResult.data.avatar_url
          : null,
      );
      setIsModerator(!moderatorResult.error && Boolean(moderatorResult.data));
      setUnread(unreadResult.count ?? 0);
    });

    return () => {
      cancelled = true;
    };
  }, [user, pathname]);

  const primaryItems: NavItem[] = [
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
    {
      href: "/notifications",
      label: "Notifications",
      icon: <Bell className="h-5 w-5" />,
      badge: unread,
      match: (path) => path.startsWith("/notifications"),
    },
    {
      href: "/studio",
      label: "Studio",
      icon: <Wrench className="h-5 w-5" />,
      match: (path) =>
        path.startsWith("/studio") || path.startsWith("/developer"),
    },
    ...(isModerator
      ? [
          {
            href: "/moderation",
            label: "Moderation",
            icon: <ShieldCheck className="h-5 w-5" />,
            match: (path: string) => path.startsWith("/moderation"),
          },
        ]
      : []),
  ];

  const accountItems: NavItem[] = [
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
      match: (path) => path.startsWith("/profile"),
    },
    {
      href: "/settings",
      label: "Settings",
      icon: <Settings className="h-5 w-5" />,
      match: (path) => path.startsWith("/settings"),
    },
  ];

  const items = [...primaryItems, ...accountItems];

  function itemClass(active: boolean): string {
    return `group relative flex h-11 w-11 items-center justify-center rounded-xl transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 ${
      active
        ? "bg-accent/15 text-accent"
        : "text-slate-400 hover:bg-white/[0.06] hover:text-white"
    }`;
  }

  function renderIcon(item: NavItem) {
    return (
      <>
        {item.icon}
        {item.badge ? (
          <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[9px] font-bold text-[#04120a]">
            {item.badge > 9 ? "9+" : item.badge}
          </span>
        ) : null}
      </>
    );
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
          {primaryItems.map((item) => {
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
                {renderIcon(item)}
                <span className="pointer-events-none absolute left-full z-50 ml-2 whitespace-nowrap rounded-lg border border-white/10 bg-[#0b1220] px-2.5 py-1 text-xs font-medium text-white opacity-0 shadow-xl transition-opacity group-hover:opacity-100">
                  {item.label}
                </span>
              </Link>
            );
          })}
        </nav>

        <div className="flex flex-col items-center gap-1.5 border-t border-white/[0.06] pt-3">
          {accountItems.map((item) => {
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
                {renderIcon(item)}
                <span className="pointer-events-none absolute left-full z-50 ml-2 whitespace-nowrap rounded-lg border border-white/10 bg-[#0b1220] px-2.5 py-1 text-xs font-medium text-white opacity-0 shadow-xl transition-opacity group-hover:opacity-100">
                  {item.label}
                </span>
              </Link>
            );
          })}
        </div>

        {!user && (
          <button
            type="button"
            onClick={() => openAuthModal("Sign in to ForgeVyn.")}
            aria-label="Sign in"
            title="Sign in"
            className="flex h-11 w-11 items-center justify-center rounded-xl text-slate-400 transition-colors hover:bg-white/[0.06] hover:text-white"
          >
            <LogIn className="h-5 w-5" />
          </button>
        )}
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
              className={`relative flex h-10 w-10 items-center justify-center rounded-xl transition-colors ${
                active
                  ? "bg-accent/15 text-accent"
                  : "text-slate-400 hover:bg-white/[0.06] hover:text-white"
              }`}
            >
              {renderIcon(item)}
            </Link>
          );
        })}

        {!user && (
          <button
            type="button"
            onClick={() => openAuthModal("Sign in to ForgeVyn.")}
            aria-label="Sign in"
            className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-400 transition-colors hover:bg-white/[0.06] hover:text-white"
          >
            <LogIn className="h-5 w-5" />
          </button>
        )}
      </nav>
    </>
  );
}
