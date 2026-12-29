"use client";
import { confirmDialog } from "@/components/confirm-dialog";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock3,
  Inbox,
  Loader,
  Mail,
  MessageSquare,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Undo2,
  UserRound,
} from "lucide-react";
import { useAuth } from "@/components/auth-modal";
import { MfaGate } from "@/components/mfa-gate";
import { PendingMessageRequests } from "@/components/pending-message-requests";
import { ModerationMonetizationPanel } from "@/components/moderation/monetization-panel";
import { supabase } from "@/lib/supabase/client";

type ReportStatus = "open" | "reviewing" | "resolved" | "dismissed";
type ReportReason = "broken" | "inappropriate" | "spam" | "clickbait" | "other";
type ModerationAction =
  | "ban"
  | "unban"
  | "warn"
  | "reviewing"
  | "resolved"
  | "dismissed";

type SafetyReportReason =
  | "harassment"
  | "spam"
  | "hate"
  | "impersonation"
  | "inappropriate"
  | "other";

type ModerationProfile = {
  id: string;
  username: string;
  display_name?: string | null;
  avatar_url?: string | null;
};
type ModerationGame = {
  id: string;
  title: string;
  creator_id: string;
  is_banned: boolean;
  banned_reason: string | null;
  is_published: boolean;
};
type ModerationReport = {
  id: string;
  game_id: string;
  reporter_id: string | null;
  reason: ReportReason;
  details: string;
  status: ReportStatus;
  created_at: string;
  game: ModerationGame | null;
  reporter: ModerationProfile | null;
  creator: ModerationProfile | null;
};

const REPORT_REASON_LABELS: Record<ReportReason, string> = {
  broken: "Broken / won't load",
  inappropriate: "Inappropriate content",
  spam: "Spam / misleading",
  clickbait: "Fake / clickbait thumbnail",
  other: "Other",
};

const SAFETY_REASON_LABELS: Record<SafetyReportReason, string> = {
  harassment: "Harassment",
  spam: "Spam",
  hate: "Hate",
  impersonation: "Impersonation",
  inappropriate: "Inappropriate",
  other: "Other",
};

type UserReportRow = {
  id: string;
  reporter_id: string;
  reported_user_id: string;
  reason: SafetyReportReason;
  details: string;
  status: ReportStatus;
  created_at: string;
  reporter: ModerationProfile | null;
  reported: ModerationProfile | null;
};

type MessageReportRow = {
  id: string;
  reporter_id: string;
  message_id: string;
  conversation_id: string;
  reported_user_id: string;
  reported_text: string;
  reason: SafetyReportReason;
  details: string;
  status: ReportStatus;
  created_at: string;
  reporter: ModerationProfile | null;
  reported: ModerationProfile | null;
};

type ModerationSection = "games" | "users" | "messages";
type ModerationWorkspace = "reports" | "monetization";

const STATUS_LABELS: Record<ReportStatus, string> = {
  open: "Open",
  reviewing: "Reviewing",
  resolved: "Resolved",
  dismissed: "Dismissed",
};

const STATUS_STYLES: Record<ReportStatus, string> = {
  open: "border-amber-400/30 bg-amber-400/10 text-amber-200",
  reviewing: "border-sky-400/30 bg-sky-400/10 text-sky-200",
  resolved: "border-accent/30 bg-accent/10 text-accent",
  dismissed: "border-white/10 bg-white/5 text-slate-400",
};

const MODERATION_FILTERS = [
  "all",
  "open",
  "reviewing",
  "resolved",
  "dismissed",
] as const;

type ModerationFilter = (typeof MODERATION_FILTERS)[number];

function moderationErrorMessage(error: {
  code?: string;
  message?: string;
}): string {
  if (error.code === "42P01" || error.code === "PGRST205") {
    return "Moderation tables are missing — run supabase/moderation.sql in the Supabase SQL editor.";
  }

  if (error.code === "42883" || error.code === "PGRST202") {
    return "Moderation functions are missing — run supabase/moderation.sql in the Supabase SQL editor.";
  }

  if (error.code === "42501") {
    return "You don't have permission for that moderation action.";
  }

  return error.message || "Something went wrong. Please try again.";
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unknown";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

export default function ModerationPage() {
  const { user, loading: authLoading, openAuthModal } = useAuth();
  const userId = user?.id;

  const [checkingAccess, setCheckingAccess] = useState(true);
  const [isModerator, setIsModerator] = useState(false);
  const [accessError, setAccessError] = useState<string | null>(null);

  const [reports, setReports] = useState<ModerationReport[]>([]);
  const [userReports, setUserReports] = useState<UserReportRow[]>([]);
  const [messageReports, setMessageReports] = useState<MessageReportRow[]>([]);
  const [loadingReports, setLoadingReports] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<ModerationFilter>("open");
  const [section, setSection] = useState<ModerationSection>("games");
  const [workspace, setWorkspace] = useState<ModerationWorkspace>("reports");
  const [refreshToken, setRefreshToken] = useState(0);

  useEffect(() => {
    let cancelled = false;

    async function checkAccess() {
      if (authLoading) return;

      if (!userId) {
        if (!cancelled) {
          setCheckingAccess(false);
          setIsModerator(false);
          setAccessError(null);
        }
        return;
      }

      if (!cancelled) {
        setCheckingAccess(true);
        setAccessError(null);
      }

      try {
        const { data, error } = await supabase.rpc("is_moderator");

        if (cancelled) return;

        if (error) {
          setAccessError(moderationErrorMessage(error));
          setIsModerator(false);
        } else {
          setIsModerator(Boolean(data));
        }

        if (!cancelled) setCheckingAccess(false);
      } catch {
        if (!cancelled) {
          setAccessError("Could not check moderator access right now.");
          setIsModerator(false);
          setCheckingAccess(false);
        }
      }
    }

    void checkAccess();

    return () => {
      cancelled = true;
    };
  }, [authLoading, userId]);

  const loadReports = useCallback(async () => {
    if (!userId || !isModerator) return;

    setLoadingReports(true);
    setLoadError(null);

    try {
      const { data, error } = await supabase
        .from("game_reports")
        .select(
          "id, game_id, reporter_id, reason, details, status, created_at",
        )
        .order("created_at", { ascending: false })
        .limit(200);

      if (error) {
        setLoadError(moderationErrorMessage(error));
        return;
      }

      const rows = (data ?? []) as ModerationReport[];
      const gameIds = [...new Set(rows.map((row) => row.game_id))];

      const [userResult, messageResult] = await Promise.all([
        supabase
          .from("user_reports")
          .select("id, reporter_id, reported_user_id, reason, details, status, created_at")
          .order("created_at", { ascending: false })
          .limit(200),
        supabase
          .from("message_reports")
          .select(
            "id, reporter_id, message_id, conversation_id, reported_user_id, reported_text, reason, details, status, created_at",
          )
          .order("created_at", { ascending: false })
          .limit(200),
      ]);

      if (userResult.error) {
        setLoadError(moderationErrorMessage(userResult.error));
        return;
      }
      if (messageResult.error) {
        setLoadError(moderationErrorMessage(messageResult.error));
        return;
      }

      const userRows = (userResult.data ?? []) as Array<Omit<UserReportRow, "reporter" | "reported">>;
      const messageRows = (messageResult.data ?? []) as Array<Omit<MessageReportRow, "reporter" | "reported">>;

      let games: ModerationGame[] = [];

      if (gameIds.length > 0) {
        const { data: gameData, error: gameError } = await supabase
          .from("games")
          .select(
            "id, title, creator_id, is_banned, banned_reason, is_published",
          )
          .in("id", gameIds);

        if (gameError) {
          setLoadError(moderationErrorMessage(gameError));
          return;
        }

        games = (gameData ?? []) as ModerationGame[];
      }

      const profileIds = [
        ...new Set([
          ...games.map((game) => game.creator_id),
          ...rows
            .map((row) => row.reporter_id)
            .filter((id): id is string => Boolean(id)),
          ...userRows.map((row) => row.reporter_id),
          ...userRows.map((row) => row.reported_user_id),
          ...messageRows.map((row) => row.reporter_id),
          ...messageRows.map((row) => row.reported_user_id),
        ]),
      ];

      let profiles: ModerationProfile[] = [];

      if (profileIds.length > 0) {
        const { data: profileData, error: profileError } = await supabase
          .from("profiles")
          .select("id, username, display_name, avatar_url")
          .in("id", profileIds);

        if (profileError) {
          setLoadError(moderationErrorMessage(profileError));
          return;
        }

        profiles = (profileData ?? []) as ModerationProfile[];
      }

      const gameById = new Map(games.map((game) => [game.id, game]));
      const profileById = new Map(
        profiles.map((profile) => [profile.id, profile]),
      );

      const nextReports: ModerationReport[] = rows.map((row) => {
        const game = gameById.get(row.game_id) ?? null;

        return {
          ...row,
          game,
          reporter: row.reporter_id
            ? profileById.get(row.reporter_id) ?? null
            : null,
          creator: game ? profileById.get(game.creator_id) ?? null : null,
        };
      });

      setReports(nextReports);
      setUserReports(
        userRows.map((row) => ({
          ...row,
          reporter: profileById.get(row.reporter_id) ?? null,
          reported: profileById.get(row.reported_user_id) ?? null,
        })),
      );
      setMessageReports(
        messageRows.map((row) => ({
          ...row,
          reporter: profileById.get(row.reporter_id) ?? null,
          reported: profileById.get(row.reported_user_id) ?? null,
        })),
      );
    } catch {
      setLoadError("Could not load moderation reports. Please try again.");
    } finally {
      setLoadingReports(false);
    }
  }, [userId, isModerator]);

  useEffect(() => {
    async function refreshReports() {
      await loadReports();
    }

    void refreshReports();
  }, [loadReports, refreshToken]);

  const refresh = useCallback(() => {
    setRefreshToken((token) => token + 1);
  }, []);

  const statusCounts = useMemo(() => {
    const counts: Record<ModerationFilter, number> = {
      all: reports.length,
      open: 0,
      reviewing: 0,
      resolved: 0,
      dismissed: 0,
    };

    for (const report of reports) {
      counts[report.status] += 1;
    }

    return counts;
  }, [reports]);

  const sectionCounts = useMemo<Record<ModerationSection, number>>(
    () => ({
      games: reports.length,
      users: userReports.length,
      messages: messageReports.length,
    }),
    [reports, userReports, messageReports],
  );

  const visibleReports = useMemo(
    () =>
      statusFilter === "all"
        ? reports
        : reports.filter((report) => report.status === statusFilter),
    [reports, statusFilter],
  );

  const visibleUserReports = useMemo(
    () =>
      statusFilter === "all"
        ? userReports
        : userReports.filter((report) => report.status === statusFilter),
    [userReports, statusFilter],
  );

  const visibleMessageReports = useMemo(
    () =>
      statusFilter === "all"
        ? messageReports
        : messageReports.filter((report) => report.status === statusFilter),
    [messageReports, statusFilter],
  );

  const currentStatusCounts = useMemo(() => {
    const source =
      section === "games"
        ? reports
        : section === "users"
          ? userReports
          : messageReports;

    const counts: Record<ModerationFilter, number> = {
      all: source.length,
      open: 0,
      reviewing: 0,
      resolved: 0,
      dismissed: 0,
    };

    for (const row of source) counts[row.status] += 1;
    return counts;
  }, [section, reports, userReports, messageReports]);

  const bannedGameCount = useMemo(() => {
    const ids = new Set<string>();

    for (const report of reports) {
      const game = report.game;
      if (game?.is_banned) ids.add(game.id);
    }

    return ids.size;
  }, [reports]);

  const stats: Array<{ label: string; value: number; icon: ReactNode }> = [
    { label: "Open", value: statusCounts.open, icon: <Inbox className="h-4 w-4" /> },
    { label: "Reviewing", value: statusCounts.reviewing, icon: <Clock3 className="h-4 w-4" /> },
    { label: "Resolved", value: statusCounts.resolved, icon: <CheckCircle2 className="h-4 w-4" /> },
    { label: "Banned games", value: bannedGameCount, icon: <Ban className="h-4 w-4" /> },
    { label: "User reports", value: sectionCounts.users, icon: <UserRound className="h-4 w-4" /> },
    { label: "Message reports", value: sectionCounts.messages, icon: <MessageSquare className="h-4 w-4" /> },
  ];

  return (
    <div className="flex flex-1 flex-col">
      <div className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 transition-colors hover:text-accent"
        >
          <ArrowLeftIcon />
          Back to feed
        </Link>

        <div className="mt-5 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <div className="flex items-center gap-2 text-accent">
              <ShieldCheck className="h-4 w-4" />
              <span className="text-xs font-semibold uppercase tracking-[0.2em]">
                Moderator tools
              </span>
            </div>
            <h1 className="mt-2 text-2xl font-semibold tracking-tight text-white sm:text-3xl">
              Moderation inbox
            </h1>
            <p className="mt-1 max-w-2xl text-sm text-slate-400">
              Review reports and moderation actions, or manage monetization
              applications, payouts and developer threads.
            </p>
          </div>

          {isModerator && (
            <button
              type="button"
              onClick={refresh}
              disabled={loadingReports}
              className="flex h-10 shrink-0 items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3 text-xs font-medium text-slate-200 transition-colors hover:border-white/20 hover:text-white disabled:cursor-wait disabled:opacity-60"
            >
              <RefreshCw className={`h-4 w-4 ${loadingReports ? "animate-spin" : ""}`} />
              Refresh
            </button>
          )}
        </div>

        {authLoading || checkingAccess ? (
          <div className="mt-12 flex flex-1 items-center justify-center py-24">
            <Loader className="h-6 w-6 animate-spin text-accent" />
          </div>
        ) : !user ? (
          <div className="mt-12 flex justify-center">
            <div className="w-full max-w-xl rounded-3xl border border-white/10 bg-white/[0.03] p-8 text-center">
              <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-amber-400/30 bg-amber-400/10 text-amber-300">
                <ShieldCheck className="h-6 w-6" />
              </span>
              <h2 className="mt-4 text-xl font-semibold text-white">
                Moderation sign-in required
              </h2>
              <p className="mt-2 text-sm text-slate-400">
                Sign in with a moderator account to read the reported games
                inbox.
              </p>
              <button
                type="button"
                onClick={() => openAuthModal("Sign in to open the moderation inbox.")}
                className="mt-6 flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-accent text-sm font-semibold text-[#04120a] transition hover:brightness-110"
              >
                <ShieldCheck className="h-4 w-4" />
                Sign in to moderate
              </button>
            </div>
          </div>
        ) : accessError ? (
          <div className="mt-12 rounded-3xl border border-rose-500/20 bg-rose-500/5 p-6">
            <div className="flex items-start gap-3">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-300" />
              <div>
                <h2 className="text-lg font-semibold text-white">
                  Moderation access check failed
                </h2>
                <p className="mt-2 text-sm text-rose-300">{accessError}</p>
                <p className="mt-2 text-xs text-slate-400">
                  Make sure the moderator SQL has been applied, then refresh.
                </p>
              </div>
            </div>
          </div>
        ) : !isModerator ? (
          <div className="mt-12 flex justify-center">
            <div className="w-full max-w-xl rounded-3xl border border-white/10 bg-white/[0.03] p-8 text-center">
              <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-white/10 bg-white/5 text-slate-300">
                <ShieldCheck className="h-6 w-6" />
              </span>
              <h2 className="mt-4 text-xl font-semibold text-white">
                You don&apos;t have moderator access
              </h2>
              <p className="mt-2 text-sm text-slate-400">
                Ask an owner to add your account to the moderator roster before
                opening the moderation inbox.
              </p>
              <Link
                href="/"
                className="mt-6 inline-flex h-11 items-center justify-center rounded-xl border border-white/10 bg-white/5 px-6 text-sm font-semibold text-white transition hover:bg-white/10"
              >
                Back to feed
              </Link>
            </div>
          </div>
        ) : (
          <MfaGate area="moderation">
            <div className="mt-8 flex flex-wrap gap-2 border-b border-white/[0.08] pb-3">
              <button
                type="button"
                onClick={() => setWorkspace("reports")}
                aria-pressed={workspace === "reports"}
                className={`flex items-center gap-2 rounded-xl border px-4 py-2.5 text-sm font-semibold transition-colors ${
                  workspace === "reports"
                    ? "border-accent/50 bg-accent/10 text-accent"
                    : "border-white/[0.08] bg-white/[0.03] text-slate-300 hover:border-white/20 hover:text-white"
                }`}
              >
                <Inbox className="h-4 w-4" />
                Reports
                <span className="rounded-full bg-black/25 px-1.5 py-0.5 text-[10px]">
                  {sectionCounts.games + sectionCounts.users + sectionCounts.messages}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setWorkspace("monetization")}
                aria-pressed={workspace === "monetization"}
                className={`flex items-center gap-2 rounded-xl border px-4 py-2.5 text-sm font-semibold transition-colors ${
                  workspace === "monetization"
                    ? "border-accent/50 bg-accent/10 text-accent"
                    : "border-white/[0.08] bg-white/[0.03] text-slate-300 hover:border-white/20 hover:text-white"
                }`}
              >
                <Mail className="h-4 w-4" />
                Monetization &amp; Payouts
              </button>
            </div>

            {workspace === "monetization" ? (
              <ModerationMonetizationPanel />
            ) : (
            <>
            <div className="mt-8 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              {stats.map((stat) => (
                <div
                  key={stat.label}
                  className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-4"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-slate-400">{stat.label}</span>
                    <span className="text-slate-500">{stat.icon}</span>
                  </div>
                  <p className="mt-2 text-2xl font-semibold text-white">
                    {stat.value}
                  </p>
                </div>
              ))}
            </div>

            <PendingMessageRequests userId={user?.id ?? ""} />

            <div className="mt-6 flex flex-wrap gap-2 border-b border-white/[0.06] pb-3">
              {(
                [
                  { id: "games", label: "Games", count: sectionCounts.games, icon: <Ban className="h-3.5 w-3.5" /> },
                  { id: "users", label: "Users", count: sectionCounts.users, icon: <UserRound className="h-3.5 w-3.5" /> },
                  { id: "messages", label: "Messages", count: sectionCounts.messages, icon: <MessageSquare className="h-3.5 w-3.5" /> },
                ] as Array<{ id: ModerationSection; label: string; count: number; icon: ReactNode }>
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSection(item.id)}
                  aria-pressed={section === item.id}
                  className={`flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-semibold transition-colors ${
                    section === item.id
                      ? "border-accent/50 bg-accent/10 text-accent"
                      : "border-white/[0.08] bg-white/[0.03] text-slate-300 hover:border-white/20 hover:text-white"
                  }`}
                >
                  {item.icon}
                  {item.label}
                  <span className="rounded-full bg-black/25 px-1.5 py-0.5 text-[10px]">
                    {item.count}
                  </span>
                </button>
              ))}
            </div>

            <div className="mt-4 flex flex-wrap gap-2">
              {MODERATION_FILTERS.map((filter) => (
                <button
                  key={filter}
                  type="button"
                  onClick={() => setStatusFilter(filter)}
                  className={`flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
                    statusFilter === filter
                      ? "border-accent/50 bg-accent/10 text-accent"
                      : "border-white/[0.08] bg-white/[0.04] text-slate-300 hover:border-white/20 hover:text-white"
                  }`}
                >
                  {filter === "all" ? "All" : STATUS_LABELS[filter]}
                  <span className="rounded-full bg-black/20 px-2 py-0.5 text-[11px] font-semibold text-slate-200">
                    {currentStatusCounts[filter]}
                  </span>
                </button>
              ))}
            </div>

            {loadError ? (
              <div className="mt-6 flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <p className="flex-1">{loadError}</p>
                <button
                  type="button"
                  onClick={refresh}
                  className="rounded-lg p-1 text-rose-200 transition-colors hover:bg-rose-500/20"
                >
                  Retry
                </button>
              </div>
            ) : loadingReports &&
              (section === "games"
                ? reports.length === 0
                : section === "users"
                  ? userReports.length === 0
                  : messageReports.length === 0) ? (
              <div className="mt-12 flex flex-1 items-center justify-center py-24">
                <Loader className="h-6 w-6 animate-spin text-accent" />
              </div>
            ) : section === "games" && visibleReports.length === 0 ? (
              <EmptyModerationSection />
            ) : section === "users" && visibleUserReports.length === 0 ? (
              <EmptyModerationSection />
            ) : section === "messages" && visibleMessageReports.length === 0 ? (
              <EmptyModerationSection />
            ) : (
              <div className="mt-6 flex flex-col gap-4">
                {section === "games" &&
                  visibleReports.map((report) => (
                    <ModerationReportCard
                      key={report.id}
                      report={report}
                      onChanged={refresh}
                    />
                  ))}

                {section === "users" &&
                  visibleUserReports.map((report) => (
                    <UserReportCard
                      key={report.id}
                      report={report}
                      onChanged={refresh}
                    />
                  ))}

                {section === "messages" &&
                  visibleMessageReports.map((report) => (
                    <MessageReportCard
                      key={report.id}
                      report={report}
                      onChanged={refresh}
                    />
                  ))}
              </div>
            )}
            </>
            )}
          </MfaGate>
        )}
      </div>
    </div>
  );
}

function EmptyModerationSection() {
  return (
    <div className="mt-12 flex flex-1 items-center justify-center">
      <div className="max-w-md rounded-3xl border border-white/10 bg-white/[0.03] p-8 text-center">
        <Inbox className="mx-auto h-10 w-10 text-slate-500" />
        <h2 className="mt-4 text-lg font-semibold text-white">No reports here</h2>
        <p className="mt-2 text-sm text-slate-400">
          There are no reports with this status right now.
        </p>
      </div>
    </div>
  );
}

async function postSafetyAction(body: Record<string, unknown>): Promise<{
  error?: string;
  warning?: string | null;
}> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;

  if (!token) return { error: "Sign in again to moderate." };

  try {
    const response = await fetch("/api/moderation/user", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    });

    const payload = (await response.json().catch(() => ({}))) as {
      error?: string;
      warning?: string | null;
    };

    if (!response.ok) {
      return { error: payload.error ?? "That action could not be completed." };
    }

    return { warning: payload.warning ?? null };
  } catch {
    return { error: "That action could not be completed. Please try again." };
  }
}

function SafetyReportCard({
  reportType,
  reportId,
  targetUserId,
  targetLabel,
  avatarUrl,
  reporterLabel,
  reason,
  details,
  status,
  createdAt,
  reportedText,
  messageId,
  onChanged,
}: {
  reportType: "user" | "message";
  reportId: string;
  targetUserId: string;
  targetLabel: string;
  avatarUrl?: string | null;
  reporterLabel: string;
  reason: SafetyReportReason;
  details: string;
  status: ReportStatus;
  createdAt: string;
  reportedText?: string;
  messageId?: string;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState<"warn" | "ban" | null>(null);
  const [banReason, setBanReason] = useState("");
  const [warnMessage, setWarnMessage] = useState("");

  async function act(
    action: "dismiss" | "resolve" | "reviewing" | "warn" | "ban" | "delete_message",
    extra: Record<string, unknown> = {},
  ) {
    if (busy) return;
    if (action === "ban" && !await confirmDialog(`Ban ${targetLabel} from ForgeVyn?`)) return;

    setBusy(true);
    setError(null);
    setNotice(null);

    const result = await postSafetyAction({
      reportType,
      reportId,
      action,
      targetUserId,
      ...extra,
    });

    if (result.error) {
      setError(result.error);
    } else {
      setForm(null);
      setNotice(result.warning ?? "Action saved and the report was updated.");
      onChanged();
    }

    setBusy(false);
  }

  return (
    <article className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-4 sm:p-5">
      <div className="flex items-start gap-3">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-white/10 bg-white/5 text-sm font-semibold text-slate-300">
          {avatarUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={avatarUrl} alt="" className="h-full w-full object-cover" />
          ) : (
            <UserRound className="h-5 w-5" />
          )}
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-white">{targetLabel}</h3>
            <span className="rounded-full border border-rose-400/30 bg-rose-500/10 px-2 py-0.5 text-[10px] font-semibold text-rose-200">
              {SAFETY_REASON_LABELS[reason]}
            </span>
            <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${STATUS_STYLES[status]}`}>
              {STATUS_LABELS[status]}
            </span>
          </div>
          <p className="mt-1 text-[11px] text-slate-500">
            Reported by {reporterLabel} · {formatDate(createdAt)}
          </p>
        </div>
      </div>

      {reportedText && (
        <div className="mt-4 rounded-xl border border-white/[0.08] bg-black/20 p-3">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
            Message text the reporter saw
          </p>
          <p className="mt-1.5 whitespace-pre-wrap break-words text-xs leading-5 text-slate-200">
            {reportedText}
          </p>
          {messageId && (
            <p className="mt-2 truncate font-mono text-[10px] text-slate-600">
              message {messageId}
            </p>
          )}
        </div>
      )}

      {details && (
        <p className="mt-3 whitespace-pre-wrap text-xs leading-5 text-slate-300">
          {details}
        </p>
      )}

      {error && (
        <p className="mt-3 flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-200">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          {error}
        </p>
      )}
      {notice && (
        <p className="mt-3 flex items-start gap-2 rounded-lg border border-accent/30 bg-accent/10 p-2.5 text-xs text-accent">
          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          {notice}
        </p>
      )}

      {form === "ban" && (
        <div className="mt-4">
          <label className="block text-xs font-medium text-slate-400">
            Ban reason
            <textarea
              value={banReason}
              onChange={(event) => setBanReason(event.target.value.slice(0, 1000))}
              maxLength={1000}
              rows={2}
              className="mt-1.5 w-full resize-none rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-sm text-white focus:border-rose-400/50 focus:outline-none"
            />
          </label>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              onClick={() => setForm(null)}
              className="rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-slate-300"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void act("ban", { reason: banReason.trim() })}
              className="rounded-lg bg-rose-500 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
            >
              Confirm ban
            </button>
          </div>
        </div>
      )}

      {form === "warn" && (
        <div className="mt-4">
          <label className="block text-xs font-medium text-slate-400">
            Warning message
            <textarea
              value={warnMessage}
              onChange={(event) => setWarnMessage(event.target.value.slice(0, 4000))}
              maxLength={4000}
              rows={3}
              className="mt-1.5 w-full resize-none rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-sm text-white focus:border-accent/50 focus:outline-none"
            />
          </label>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              onClick={() => setForm(null)}
              className="rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-slate-300"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy || !warnMessage.trim()}
              onClick={() => void act("warn", { message: warnMessage.trim() })}
              className="rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-[#04120a] disabled:opacity-50"
            >
              Send warning
            </button>
          </div>
        </div>
      )}

      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => void act("dismiss")}
          className="rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-slate-300 transition-colors hover:text-white disabled:opacity-50"
        >
          Dismiss
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void act("resolve")}
          className="rounded-lg border border-accent/30 bg-accent/10 px-3 py-1.5 text-xs font-medium text-accent disabled:opacity-50"
        >
          Resolve
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void act("reviewing")}
          className="rounded-lg border border-sky-400/30 bg-sky-400/10 px-3 py-1.5 text-xs font-medium text-sky-200 disabled:opacity-50"
        >
          Reviewing
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => setForm("warn")}
          className="rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:text-accent disabled:opacity-50"
        >
          Warn {reportType === "message" ? "sender" : "user"}
        </button>
        {reportType === "message" && messageId && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void act("delete_message", { messageId })}
            className="flex items-center gap-1.5 rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-1.5 text-xs font-medium text-amber-200 disabled:opacity-50"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Delete message
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => setForm("ban")}
          className="flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-200 disabled:opacity-50"
        >
          <Ban className="h-3.5 w-3.5" />
          Ban user
        </button>
      </div>
    </article>
  );
}

function UserReportCard({
  report,
  onChanged,
}: {
  report: UserReportRow;
  onChanged: () => void;
}) {
  return (
    <SafetyReportCard
      reportType="user"
      reportId={report.id}
      targetUserId={report.reported_user_id}
      targetLabel={
        report.reported?.display_name
          ? `${report.reported.display_name} (@${report.reported.username})`
          : `@${report.reported?.username ?? "player"}`
      }
      avatarUrl={report.reported?.avatar_url}
      reporterLabel={`@${report.reporter?.username ?? "player"}`}
      reason={report.reason}
      details={report.details}
      status={report.status}
      createdAt={report.created_at}
      onChanged={onChanged}
    />
  );
}

function MessageReportCard({
  report,
  onChanged,
}: {
  report: MessageReportRow;
  onChanged: () => void;
}) {
  return (
    <SafetyReportCard
      reportType="message"
      reportId={report.id}
      targetUserId={report.reported_user_id}
      targetLabel={
        report.reported?.display_name
          ? `${report.reported.display_name} (@${report.reported.username})`
          : `@${report.reported?.username ?? "player"}`
      }
      avatarUrl={report.reported?.avatar_url}
      reporterLabel={`@${report.reporter?.username ?? "player"}`}
      reason={report.reason}
      details={report.details}
      status={report.status}
      createdAt={report.created_at}
      reportedText={report.reported_text}
      messageId={report.message_id}
      onChanged={onChanged}
    />
  );
}

function ArrowLeftIcon() {
  return (
    <svg
      className="h-4 w-4"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M19 12H5" />
      <path d="M12 19l-7-7 7-7" />
    </svg>
  );
}

function ModerationReportCard({
  report,
  onChanged,
}: {
  report: ModerationReport;
  onChanged: () => void;
}) {
  const { user } = useAuth();
  const game = report.game;

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState<"ban" | "warn" | null>(null);
  const [banReason, setBanReason] = useState("");
  const [warnSubject, setWarnSubject] = useState("");
  const [warnMessage, setWarnMessage] = useState("");

  const isBanned = Boolean(game?.is_banned);
  const reasonLabel = REPORT_REASON_LABELS[report.reason] ?? "Other";

  function openBanForm() {
    setForm("ban");
    setError(null);
    setNotice(null);
    setBanReason(game?.banned_reason ?? "");
  }

  function openWarnForm() {
    setForm("warn");
    setError(null);
    setNotice(null);
    setWarnSubject(`Warning about ${game?.title ?? "this game"}`);
    setWarnMessage("");
  }

  async function logAction(action: ModerationAction, note = "") {
    const { error } = await supabase.from("moderation_actions").insert({
      moderator_id: user?.id ?? null,
      game_id: game?.id ?? null,
      report_id: report.id,
      action,
      note: note.slice(0, 4000),
      email_sent: false,
    });

    return { error };
  }

  async function handleBan() {
    if (!user || !game || busy) return;

    const reason = banReason.trim();

    if (!reason) {
      setError("Add a reason for the ban.");
      return;
    }

    setBusy(true);
    setError(null);
    setNotice(null);

    const { data: sessionData, error: sessionError } =
      await supabase.auth.getSession();

    const token = sessionData.session?.access_token;

    if (sessionError || !token) {
      setError("Your session expired. Please sign in again.");
      setBusy(false);
      return;
    }

    const response = await fetch("/api/moderation/ban", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        gameId: game.id,
        reportId: report.id,
        reason,
      }),
    });

    const payload = (await response.json().catch(() => null)) as {
      error?: string;
      warning?: string;
      emailSent?: boolean;
      notificationSent?: boolean;
    } | null;

    setBusy(false);

    if (!response.ok) {
      setError(payload?.error ?? "Could not ban that game.");
      return;
    }

    setForm(null);
    setNotice(
      payload?.warning ??
        "Game banned. The developer received a notification and email.",
    );
    onChanged();
  }

  async function handleRestore() {
    if (!user || !game || busy) return;

    setBusy(true);
    setError(null);
    setNotice(null);

    const { error: gameError } = await supabase
      .from("games")
      .update({
        is_banned: false,
        banned_at: null,
        banned_reason: "",
      })
      .eq("id", game.id);

    if (gameError) {
      setError(moderationErrorMessage(gameError));
      setBusy(false);
      return;
    }

    const { error: logError } = await logAction("unban", "Game restored.");

    setBusy(false);

    if (logError) {
      setNotice("Game restored. The audit log could not be saved.");
      onChanged();
      return;
    }

    setNotice("Game restored.");
    onChanged();
  }

  async function handleStatusChange(
    status: "reviewing" | "resolved" | "dismissed",
  ) {
    if (!user || busy) return;

    setBusy(true);
    setError(null);
    setNotice(null);

    const { error } = await supabase
      .from("game_reports")
      .update({ status })
      .eq("id", report.id);

    if (error) {
      setError(moderationErrorMessage(error));
      setBusy(false);
      return;
    }

    const { error: logError } = await logAction(
      status,
      `Report marked ${status}.`,
    );

    setBusy(false);

    if (logError) {
      setNotice(`Report marked ${status}. The audit log could not be saved.`);
      onChanged();
      return;
    }

    setNotice(`Report marked ${status}.`);
    onChanged();
  }

  async function handleWarn() {
    if (!user || !game || busy) return;

    const message = warnMessage.trim();

    if (!message) {
      setError("Write a warning message before sending.");
      return;
    }

    if (message.length > 4000) {
      setError("The warning message must be 4000 characters or fewer.");
      return;
    }

    setBusy(true);
    setError(null);
    setNotice(null);

    const { data: sessionData, error: sessionError } =
      await supabase.auth.getSession();

    const token = sessionData.session?.access_token;

    if (sessionError || !token) {
      setError("Your session expired. Please sign in again.");
      setBusy(false);
      return;
    }

    const response = await fetch("/api/moderation/warn", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        gameId: game.id,
        reportId: report.id,
        subject: warnSubject.trim(),
        message,
      }),
    });

    const payload = (await response.json().catch(() => null)) as {
      error?: string;
      warning?: string;
      emailSent?: boolean;
      notificationSent?: boolean;
    } | null;

    setBusy(false);

    if (!response.ok) {
      setError(payload?.error ?? "Could not send the warning email.");
      return;
    }

    setForm(null);
    setNotice(
      payload?.warning ?? "Warning delivered to the developer's notifications.",
    );
    onChanged();
  }

  return (
    <article className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-4 sm:p-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="truncate text-base font-semibold text-white">
              {game?.title ?? "Game no longer available"}
            </h2>
            <span
              className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${STATUS_STYLES[report.status]}`}
            >
              {STATUS_LABELS[report.status]}
            </span>
            {isBanned && (
              <span className="rounded-full border border-rose-400/30 bg-rose-500/10 px-2.5 py-0.5 text-[11px] font-medium text-rose-200">
                <Ban className="mr-1 inline h-3 w-3" />
                Banned
              </span>
            )}
            {!game?.is_published && (
              <span className="rounded-full border border-white/10 bg-white/5 px-2.5 py-0.5 text-[11px] font-medium text-slate-400">
                Draft
              </span>
            )}
          </div>

          <p className="mt-1 text-xs text-slate-400">
            <span className="font-medium text-rose-300">{reasonLabel}</span>
            <span className="mx-1.5 text-slate-600">·</span>
            Reported by @{report.reporter?.username ?? "deleted user"}
            <span className="mx-1.5 text-slate-600">·</span>
            Creator @{report.creator?.username ?? "unknown"}
            <span className="mx-1.5 text-slate-600">·</span>
            {formatDate(report.created_at)}
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap gap-2">
          {game && !isBanned ? (
            <button
              type="button"
              onClick={openBanForm}
              disabled={busy}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-rose-400/25 bg-rose-500/10 px-2.5 text-xs font-medium text-rose-200 transition-colors hover:bg-rose-500/20 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Ban className="h-3.5 w-3.5" />
              Ban game
            </button>
          ) : game ? (
            <button
              type="button"
              onClick={handleRestore}
              disabled={busy}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-accent/25 bg-accent/10 px-2.5 text-xs font-medium text-accent transition-colors hover:bg-accent/20 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? (
                <Loader className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Undo2 className="h-3.5 w-3.5" />
              )}
              Restore
            </button>
          ) : null}

          {game && (
            <button
              type="button"
              onClick={openWarnForm}
              disabled={busy}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-sky-400/25 bg-sky-400/10 px-2.5 text-xs font-medium text-sky-200 transition-colors hover:bg-sky-400/20 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Mail className="h-3.5 w-3.5" />
              Warn developer
            </button>
          )}
        </div>
      </div>

      <div className="mt-4 rounded-xl border border-white/[0.06] bg-black/20 p-3 text-sm text-slate-300">
        {report.details ? (
          <p className="whitespace-pre-wrap break-words">{report.details}</p>
        ) : (
          <p className="text-slate-500">
            No extra details were provided.
          </p>
        )}
      </div>

      {game?.is_banned && game.banned_reason ? (
        <p className="mt-3 rounded-xl border border-amber-400/20 bg-amber-400/10 p-3 text-xs text-amber-200">
          <span className="font-semibold">Ban reason:</span>{" "}
          {game.banned_reason}
        </p>
      ) : null}

      <div className="mt-4 flex flex-wrap gap-2">
        {(["reviewing", "resolved", "dismissed"] as const).map((status) => (
          <button
            key={status}
            type="button"
            onClick={() => handleStatusChange(status)}
            disabled={busy || report.status === status}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.04] px-2.5 text-xs font-medium text-slate-300 transition-colors hover:border-white/20 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            {status === "reviewing" ? (
              <Clock3 className="h-3.5 w-3.5" />
            ) : status === "resolved" ? (
              <CheckCircle2 className="h-3.5 w-3.5" />
            ) : (
              <Ban className="h-3.5 w-3.5" />
            )}
            {status === "reviewing"
              ? "Reviewing"
              : status === "resolved"
                ? "Resolve"
                : "Dismiss"}
          </button>
        ))}
      </div>

      {form === "ban" && game ? (
        <div className="mt-4 rounded-xl border border-amber-400/20 bg-amber-400/[0.06] p-4">
          <label className="block">
            <span className="text-xs font-medium text-amber-100">
              Reason for ban
            </span>
            <textarea
              value={banReason}
              onChange={(event) => setBanReason(event.target.value)}
              maxLength={1000}
              rows={3}
              placeholder="Why is this game being banned?"
              className="mt-1.5 w-full resize-none rounded-xl border border-white/10 bg-black/30 px-3 py-2.5 text-sm text-white placeholder:text-slate-600 focus:border-amber-400/50 focus:outline-none focus:ring-2 focus:ring-amber-400/30"
            />
            <span className="mt-1 block text-right text-[11px] text-amber-200/60">
              {banReason.length}/1000
            </span>
          </label>

          <div className="mt-3 flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => setForm(null)}
              disabled={busy}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 text-xs font-medium text-slate-300 transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleBan}
              disabled={busy || !banReason.trim()}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-rose-500 px-3 text-xs font-semibold text-white transition-colors hover:bg-rose-400 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? (
                <Loader className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Ban className="h-3.5 w-3.5" />
              )}
              Ban game
            </button>
          </div>
        </div>
      ) : null}

      {form === "warn" && game ? (
        <div className="mt-4 rounded-xl border border-accent/20 bg-accent/[0.05] p-4">
          <label className="block">
            <span className="text-xs font-medium text-slate-300">Subject</span>
            <input
              value={warnSubject}
              onChange={(event) => setWarnSubject(event.target.value)}
              maxLength={160}
              className="mt-1.5 h-10 w-full rounded-xl border border-white/10 bg-black/30 px-3 text-sm text-white placeholder:text-slate-600 focus:border-accent/50 focus:outline-none focus:ring-2 focus:ring-accent/30"
            />
          </label>

          <label className="mt-3 block">
            <span className="text-xs font-medium text-slate-300">Message</span>
            <textarea
              value={warnMessage}
              onChange={(event) => setWarnMessage(event.target.value)}
              maxLength={4000}
              rows={4}
              placeholder="Tell the developer what to fix."
              className="mt-1.5 w-full resize-none rounded-xl border border-white/10 bg-black/30 px-3 py-2.5 text-sm text-white placeholder:text-slate-600 focus:border-accent/50 focus:outline-none focus:ring-2 focus:ring-accent/30"
            />
            <span className="mt-1 block text-right text-[11px] text-slate-500">
              {warnMessage.length}/4000
            </span>
          </label>

          <p className="mt-2 text-[11px] text-slate-500">
            The developer receives this in their in-app notifications. An email
            is also sent when Resend is configured.
          </p>

          <div className="mt-3 flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => setForm(null)}
              disabled={busy}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 text-xs font-medium text-slate-300 transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleWarn}
              disabled={busy || !warnMessage.trim()}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-3 text-xs font-semibold text-[#04120a] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? (
                <Loader className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Mail className="h-3.5 w-3.5" />
              )}
              Send warning
            </button>
          </div>
        </div>
      ) : null}

      {error ? (
        <div className="mt-4 flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <p>{error}</p>
        </div>
      ) : null}

      {notice ? (
        <div className="mt-4 flex items-start gap-2 rounded-xl border border-accent/30 bg-accent/10 p-3 text-xs text-accent">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          <p>{notice}</p>
        </div>
      ) : null}
    </article>
  );
}
