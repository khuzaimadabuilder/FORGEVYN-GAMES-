"use client";

import { useCallback, useEffect, useState } from "react";
import {
  BadgeDollarSign,
  CheckCircle2,
  Clock3,
  Loader,
  Play,
  ShieldCheck,
} from "lucide-react";
import { supabase } from "@/lib/supabase/client";
import { useAuth } from "@/components/auth-modal";
import { confirmDialog } from "@/components/confirm-dialog";
import { useToast } from "@/components/toast";
import { formatStorage } from "@/lib/storage";

const REQUIRED_ADS_FOUNDING = 5_000;
const REQUIRED_ADS_STANDARD = 10_000;
const MIN_PAYOUT = 50;

type PlayStat = {
  game_id: string;
  plays: number;
  active_play_seconds: number;
  games: { title: string } | { title: string }[] | null;
};

type LedgerRow = {
  id: string;
  kind: string;
  amount: number;
  formula: string;
  created_at: string;
};

function num(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function formatMoney(value: number): string {
  return value.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatMinutes(seconds: number): string {
  return Math.floor(seconds / 60).toLocaleString("en-US");
}

export function StudioEarnings() {
  const { developer, refreshDeveloper } = useAuth();
  const { showToast } = useToast();

  const [balance, setBalance] = useState(0);
  const [adsPlayed, setAdsPlayed] = useState(0);
  const [totalPoints, setTotalPoints] = useState(0);
  const [stats, setStats] = useState<PlayStat[]>([]);
  const [ledger, setLedger] = useState<LedgerRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);

  const refresh = useCallback(() => {
    setRefreshToken((token) => token + 1);
  }, []);

  useEffect(() => {
    const developerId = developer?.id;
    if (!developerId) return;

    let cancelled = false;

    async function load() {
      setLoading(true);
      setError(null);

      try {
        const { data: sessionData } = await supabase.auth.getSession();
        const token = sessionData.session?.access_token;

        if (!token) {
          if (!cancelled) setError("Sign in again to load earnings.");
          return;
        }

        // Read-only route. Legacy settle_ad_revenue() is intentionally NOT called.
        const response = await fetch("/api/studio/earnings", {
          headers: { Authorization: `Bearer ${token}` },
        });
        const result = (await response.json().catch(() => null)) as
          | {
              balance?: unknown;
              adsPlayed?: number;
              totalPoints?: number;
              stats?: PlayStat[];
              ledger?: LedgerRow[];
              error?: string;
            }
          | null;

        if (cancelled) return;

        if (!response.ok || !result) {
          setError(result?.error ?? "Could not load earnings.");
        } else {
          setBalance(num(result.balance));
          setAdsPlayed(num(result.adsPlayed));
          setTotalPoints(num(result.totalPoints));
          setStats(result.stats ?? []);
          setLedger(result.ledger ?? []);
        }
      } catch {
        if (!cancelled) setError("Could not load earnings. Try again.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void load();

    return () => {
      cancelled = true;
    };
  }, [developer, refreshToken]);

  if (!developer) return null;

  const requiredAds = developer.is_founding_dev
    ? REQUIRED_ADS_FOUNDING
    : REQUIRED_ADS_STANDARD;
  const eligible = adsPlayed >= requiredAds;
  const status = developer.monetization_status ?? "pending";
  const isMonetized = developer.is_monetized || status === "approved";

  async function requestMonetization() {
    if (busy || !eligible) return;

    setBusy(true);
    setError(null);
    setNotice(null);

    const { error: rpcError } = await supabase.rpc(
      "submit_monetization_application",
      { p_country_code: null, p_applicant_note: "" },
    );

    setBusy(false);

    if (rpcError) {
      setError(rpcError.message);
      return;
    }

    setNotice("Monetization requested — it is now awaiting review.");
    refreshDeveloper();
    refresh();
  }

  async function requestPayout() {
    if (busy || !isMonetized || balance < MIN_PAYOUT) return;

    const confirmed = await confirmDialog({
      title: "Request a payout?",
      message: `Your current balance is ${formatMoney(balance)}. Taxes will be applied at payout time and the payout is subject to review. Minimum payout is ${formatMoney(MIN_PAYOUT)}.`,
      confirmLabel: "Request payout",
    });
    if (!confirmed) return;

    setBusy(true);
    setError(null);
    setNotice(null);

    const { error: rpcError } = await supabase.rpc("request_payout_v2", {
      p_payout_method: "manual",
      p_payout_destination_ref: "",
      p_country_code: null,
    });

    setBusy(false);

    if (rpcError) {
      showToast(rpcError.message, "error");
      return;
    }

    showToast("Payout requested. Moderation will review and settle taxes.", "success");
    refresh();
  }

  return (
    <div className="mt-8">
      <div className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-white">Earnings</h2>
            <p className="mt-1 text-xs text-slate-400">
              Revenue is calculated server-side only. Payouts are subject to review,
              and taxes will be applied later based on your country.
            </p>
          </div>
          <span
            className={`rounded-full border px-3 py-1 text-xs font-medium ${
              status === "approved"
                ? "border-accent/30 bg-accent/10 text-accent"
                : status === "requested"
                  ? "border-sky-400/30 bg-sky-400/10 text-sky-200"
                  : "border-white/10 bg-white/5 text-slate-300"
            }`}
          >
            {status}
          </span>
        </div>

        <div className="mt-4 rounded-xl border border-amber-400/25 bg-amber-400/5 px-4 py-3 text-xs text-amber-200">
          35% goes to the platform and 65% to the developer ad-point pool
          <strong> before tax</strong>. Taxes are handled at payout time based on
          your country, not pre-split from the ad pool. Balances are server-only;
          nothing in the app can credit your balance or submit point totals.
        </div>

        <div className="mt-5 grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-white/[0.06] bg-black/20 p-4">
            <p className="flex items-center gap-1.5 text-xs text-slate-400">
              <BadgeDollarSign className="h-3.5 w-3.5 text-accent" />
              Pre-tax balance
            </p>
            <p className="mt-2 text-xl font-semibold text-white">
              {formatMoney(balance)}
            </p>
          </div>
          <div className="rounded-xl border border-white/[0.06] bg-black/20 p-4">
            <p className="flex items-center gap-1.5 text-xs text-slate-400">
              <Play className="h-3.5 w-3.5 text-accent" />
              Verified ads played
            </p>
            <p className="mt-2 text-xl font-semibold text-white">
              {adsPlayed.toLocaleString("en-US")}
            </p>
          </div>
          <div className="rounded-xl border border-white/[0.06] bg-black/20 p-4">
            <p className="flex items-center gap-1.5 text-xs text-slate-400">
              <Clock3 className="h-3.5 w-3.5 text-accent" />
              Ad points
            </p>
            <p className="mt-2 text-xl font-semibold text-white">
              {Math.round(totalPoints).toLocaleString("en-US")}
            </p>
          </div>
        </div>

        <div className="mt-5 rounded-xl border border-white/[0.06] bg-black/20 p-4">
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-400">Monetization requirement</span>
            <span className={eligible ? "text-accent" : "text-amber-200"}>
              {eligible ? "Eligible" : "Not yet eligible"}
            </span>
          </div>
          <p className="mt-2 text-[11px] text-slate-500">
            {developer.is_founding_dev
              ? `Founding Devs qualify at ${REQUIRED_ADS_FOUNDING.toLocaleString("en-US")} verified ads played.`
              : `Standard developers qualify at ${REQUIRED_ADS_STANDARD.toLocaleString("en-US")} verified ads played (Founding Devs qualify at 5,000).`}
          </p>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <Requirement
              label="Verified ads"
              value={adsPlayed}
              required={requiredAds}
            />
            <Requirement
              label="Ad points"
              value={Math.round(totalPoints)}
              required={requiredAds}
            />
          </div>
          <button
            type="button"
            onClick={requestMonetization}
            disabled={busy || status === "approved" || status === "requested"}
            className="mt-4 flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-accent text-sm font-semibold text-[#04120a] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {busy ? (
              <Loader className="h-4 w-4 animate-spin" />
            ) : (
              <CheckCircle2 className="h-4 w-4" />
            )}
            {status === "approved"
              ? "Monetization approved"
              : status === "requested"
                ? "Request pending"
                : "Request Monetization"}
          </button>

          {isMonetized && (
            <button
              type="button"
              onClick={requestPayout}
              disabled={busy || balance < MIN_PAYOUT}
              className="mt-2 flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-accent/40 bg-accent/10 text-sm font-semibold text-accent transition hover:bg-accent/20 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <BadgeDollarSign className="h-4 w-4" />
              {balance < MIN_PAYOUT
                ? `Payout available at ${formatMoney(MIN_PAYOUT)}`
                : `Request payout (${formatMoney(balance)})`}
            </button>
          )}
        </div>

        {error && (
          <p className="mt-4 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
            {error}
          </p>
        )}

        {notice && (
          <p className="mt-4 flex items-center gap-2 rounded-xl border border-accent/30 bg-accent/10 p-3 text-xs text-accent">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {notice}
          </p>
        )}
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <section className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5">
          <h3 className="text-sm font-medium text-white">Per-game play time</h3>
          {loading ? (
            <div className="mt-4 space-y-2">
              {Array.from({ length: 3 }, (_, index) => (
                <div
                  key={index}
                  className="skeleton-shimmer h-11 rounded-xl"
                />
              ))}
            </div>
          ) : stats.length === 0 ? (
            <p className="mt-3 text-xs text-slate-500">No plays recorded yet.</p>
          ) : (
            <ul className="mt-4 space-y-2">
              {stats.map((stat) => {
                const embed = stat.games;
                const title = Array.isArray(embed)
                  ? embed[0]?.title
                  : embed?.title;
                return (
                  <li
                    key={stat.game_id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-black/20 p-3 text-xs"
                  >
                    <span className="truncate text-white">
                      {title ?? stat.game_id}
                    </span>
                    <span className="shrink-0 text-slate-400">
                      {num(stat.plays).toLocaleString("en-US")} plays ·{" "}
                      {formatMinutes(num(stat.active_play_seconds))} min
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5">
          <div className="flex items-center gap-2 text-sm font-medium text-white">
            <ShieldCheck className="h-4 w-4 text-accent" />
            Revenue ledger
          </div>
          <p className="mt-1 text-[11px] text-slate-500">
            Backend-only historical rows. Settlement is paused while the new
            ad-point pool model is reviewed; no client action can credit balances.
          </p>
          {loading ? (
            <div className="mt-4 space-y-2">
              {Array.from({ length: 3 }, (_, index) => (
                <div
                  key={index}
                  className="skeleton-shimmer h-14 rounded-xl"
                />
              ))}
            </div>
          ) : ledger.length === 0 ? (
            <p className="mt-3 text-xs text-slate-500">No ledger entries yet.</p>
          ) : (
            <ul className="mt-4 space-y-2">
              {ledger.map((row) => (
                <li
                  key={row.id}
                  className="rounded-xl border border-white/[0.06] bg-black/20 p-3"
                >
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-xs font-medium uppercase tracking-wide text-slate-300">
                      {row.kind}
                    </span>
                    <span className="text-sm font-semibold text-accent">
                      {formatMoney(num(row.amount))}
                    </span>
                  </div>
                  <p className="mt-1 text-[10px] text-slate-500">{row.formula}</p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <p className="mt-4 text-[11px] text-slate-500">
        Storage accounting is still capped at {formatStorage(5_368_709_120)} in
        Supabase.
      </p>
    </div>
  );
}

function Requirement({
  label,
  value,
  required,
}: {
  label: string;
  value: number;
  required: number;
}) {
  const progress = Math.min(100, Math.round((value / Math.max(1, required)) * 100));
  const radius = 26;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (progress / 100) * circumference;
  const complete = progress >= 100;

  return (
    <div className="flex items-center gap-3 rounded-xl border border-white/[0.06] bg-white/[0.02] p-3">
      <svg viewBox="0 0 64 64" className="h-16 w-16 shrink-0 -rotate-90">
        <circle
          cx="32"
          cy="32"
          r={radius}
          fill="none"
          stroke="rgba(255,255,255,0.08)"
          strokeWidth="6"
        />
        <circle
          cx="32"
          cy="32"
          r={radius}
          fill="none"
          stroke={complete ? "#22c55e" : "#fbbf24"}
          strokeWidth="6"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          className="transition-[stroke-dashoffset] duration-700 ease-out"
        />
      </svg>

      <div className="min-w-0">
        <p className="text-[11px] text-slate-400">{label}</p>
        <p className="mt-0.5 truncate text-sm font-semibold text-white">
          {value.toLocaleString("en-US")} / {required.toLocaleString("en-US")}
        </p>
        <p className={`text-[10px] ${complete ? "text-accent" : "text-slate-500"}`}>
          {progress}%
        </p>
      </div>
    </div>
  );
}
