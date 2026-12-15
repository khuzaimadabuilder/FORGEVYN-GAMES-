"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Bell,
  Gamepad2,
  LogIn,
  MoreHorizontal,
  Search,
  Send,
  Settings,
  ShieldCheck,
  UserRound,
  Wrench,
  X,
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
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const [unreadMessages, setUnreadMessages] = useState(0);
  const [unreadTick, setUnreadTick] = useState(0);
  const [moreOpen, setMoreOpen] = useState(false);

  // Chat pages announce when messages are read so the badge clears instantly.
  useEffect(() => {
    const onUnreadChange = () => setUnreadTick((value) => value + 1);
    window.addEventListener("forgevyn:unread", onUnreadChange);
    return () => window.removeEventListener("forgevyn:unread", onUnreadChange);
  }, []);

  useEffect(() => {
    if (!user) {
      queueMicrotask(() => {
        setAvatarUrl(null);
        setIsModerator(false);
        setUnreadNotifications(0);
        setUnreadMessages(0);
      });
      return;
    }

    let cancelled = false;

    queueMicrotask(async () => {
      const [profileResult, moderatorResult, notificationResult, messageResult] =
        await Promise.all([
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
          supabase.rpc("unread_message_count"),
        ]);

      if (cancelled) return;

      setAvatarUrl(
        typeof profileResult.data?.avatar_url === "string"
          ? profileResult.data.avatar_url
          : null,
      );
      setIsModerator(!moderatorResult.error && Boolean(moderatorResult.data));
      setUnreadNotifications(notificationResult.count ?? 0);
      setUnreadMessages(
        messageResult.error ? 0 : Number(messageResult.data ?? 0),
      );
    });

    return () => {
      cancelled = true;
    };
  }, [user, pathname, unreadTick]);

  const contentItems: NavItem[] = [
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
      icon: <Send className="h-5 w-5" />,
      badge: unreadMessages,
      match: (path) => path.startsWith("/messages"),
    },
    {
      href: "/notifications",
      label: "Notifications",
      icon: <Bell className="h-5 w-5" />,
      badge: unreadNotifications,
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

  // Phones get the five main destinations plus a "More" sheet.
  const mobileMain: NavItem[] = [
    contentItems[0],
    contentItems[1],
    contentItems[2],
    contentItems[3],
    accountItems[0],
  ];
  const mobileMore: NavItem[] = [
    ...contentItems.slice(4),
    accountItems[1],
  ];

  function itemClass(active: boolean): string {
    return `group relative flex h-11 w-11 items-center justify-center rounded-xl transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 active:scale-95 ${
      active
        ? "bg-accent/15 text-accent shadow-[0_0_22px_-8px_rgba(34,197,94,0.9)]"
        : "text-slate-400 hover:bg-white/[0.06] hover:text-white"
    }`;
  }

  function renderIcon(item: NavItem, indicator = false) {
    return (
      <>
        {item.icon}
        {indicator && item.match(pathname) && (
          <span className="absolute -left-2.5 top-1/2 h-5 w-0.5 -translate-y-1/2 rounded-full bg-accent" />
        )}
        {item.badge ? (
          <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[9px] font-bold text-[#04120a]">
            {item.badge > 9 ? "9+" : item.badge}
          </span>
        ) : null}
      </>
    );
  }

  function tooltip(item: NavItem) {
    return (
      <span className="pointer-events-none absolute left-full z-50 ml-2 whitespace-nowrap rounded-lg border border-white/10 bg-[#0b1220] px-2.5 py-1 text-xs font-medium text-white opacity-0 shadow-xl transition-opacity group-hover:opacity-100">
        {item.label}
      </span>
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
          className="mb-2 flex h-10 w-10 items-center justify-center rounded-xl border border-accent/30 bg-accent/10 transition-transform hover:scale-105"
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
          {contentItems.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              aria-label={item.label}
              title={item.label}
              aria-current={item.match(pathname) ? "page" : undefined}
              className={itemClass(item.match(pathname))}
            >
              {renderIcon(item, true)}
              {tooltip(item)}
            </Link>
          ))}
        </nav>

        <div className="flex flex-col items-center gap-1.5 border-t border-white/[0.06] pt-3">
          {accountItems.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              aria-label={item.label}
              title={item.label}
              aria-current={item.match(pathname) ? "page" : undefined}
              className={itemClass(item.match(pathname))}
            >
              {renderIcon(item, true)}
              {tooltip(item)}
            </Link>
          ))}

          {!user && (
            <button
              type="button"
              onClick={() => openAuthModal("Sign in to ForgeVyn.")}
              aria-label="Sign in"
              title="Sign in"
              className="flex h-11 w-11 items-center justify-center rounded-xl text-slate-400 transition-all hover:bg-white/[0.06] hover:text-white active:scale-95"
            >
              <LogIn className="h-5 w-5" />
            </button>
          )}
        </div>
      </aside>

      {/* Mobile bottom icon bar */}
      <nav
        aria-label="Main"
        className="fixed inset-x-0 bottom-0 z-50 flex h-16 items-center justify-around border-t border-white/[0.06] bg-background/95 px-1 backdrop-blur-xl sm:hidden"
      >
        {mobileMain.map((item) => (
          <Link
            key={item.href}
            href={item.href}
            aria-label={item.label}
            aria-current={item.match(pathname) ? "page" : undefined}
            className={`relative flex h-10 w-10 items-center justify-center rounded-xl transition-all active:scale-95 ${
              item.match(pathname)
                ? "bg-accent/15 text-accent"
                : "text-slate-400 hover:bg-white/[0.06] hover:text-white"
            }`}
          >
            {renderIcon(item)}
          </Link>
        ))}

        {mobileMore.length > 0 && (
          <button
            type="button"
            onClick={() => setMoreOpen(true)}
            aria-label="More"
            aria-expanded={moreOpen}
            className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-400 transition-all hover:bg-white/[0.06] hover:text-white active:scale-95"
          >
            <MoreHorizontal className="h-5 w-5" />
          </button>
        )}
      </nav>

      {/* Mobile "More" sheet */}
      {moreOpen && (
        <div className="fixed inset-0 z-[60] sm:hidden">
          <button
            type="button"
            aria-label="Close menu"
            onClick={() => setMoreOpen(false)}
            className="absolute inset-0 bg-black/60 backdrop-blur-sm"
          />
          <div className="animate-slide-up absolute inset-x-0 bottom-16 rounded-t-3xl border-t border-white/10 bg-[#0b1220] p-4 pb-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <p className="text-sm font-semibold text-white">More</p>
              <button
                type="button"
                onClick={() => setMoreOpen(false)}
                aria-label="Close menu"
                className="rounded-lg p-2 text-slate-400 hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-3 grid grid-cols-4 gap-2">
              {mobileMore.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setMoreOpen(false)}
                  className={`flex flex-col items-center gap-1.5 rounded-xl border border-white/[0.06] px-2 py-3 text-[11px] font-medium transition-colors ${
                    item.match(pathname)
                      ? "bg-accent/10 text-accent"
                      : "bg-white/[0.03] text-slate-300"
                  }`}
                >
                  {item.icon}
                  {item.label}
                </Link>
              ))}

              {!user && (
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    openAuthModal("Sign in to ForgeVyn.");
                  }}
                  className="flex flex-col items-center gap-1.5 rounded-xl border border-white/[0.06] bg-white/[0.03] px-2 py-3 text-[11px] font-medium text-slate-300"
                >
                  <LogIn className="h-5 w-5" />
                  Sign in
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
