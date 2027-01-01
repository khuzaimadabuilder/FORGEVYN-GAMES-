"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  BadgeDollarSign,
  CheckCircle2,
  Clock3,
  ImagePlus,
  Loader,
  MessageSquare,
  Receipt,
  Send,
  ShieldOff,
  X,
} from "lucide-react";
import { confirmDialog } from "@/components/confirm-dialog";
import { useToast } from "@/components/toast";
import {
  formatReceiptDate,
  moderationToken,
  resolveReceiptUrl,
  uploadReceipts,
} from "@/lib/moderation/client";
import { PAYOUT_BUCKET } from "@/lib/moderation/monetization";
import type {
  MonetizationDevRow,
  MonetizationThreadEntry,
  PayoutLogEntry,
} from "@/lib/moderation/monetization";

type PanelTab = "applications" | "monetized" | "payouts" | "threads";

type State = {
  developers: MonetizationDevRow[];
  payouts: PayoutLogEntry[];
  thread: MonetizationThreadEntry[];
};

const TABS: Array<{ id: PanelTab; label: string; icon: ReactNode }> = [
  { id: "applications", label: "Applications", icon: <Clock3 className="h-3.5 w-3.5" /> },
  { id: "monetized", label: "Monetized devs", icon: <CheckCircle2 className="h-3.5 w-3.5" /> },
  { id: "payouts", label: "Payout log", icon: <Receipt className="h-3.5 w-3.5" /> },
  { id: "threads", label: "Dev-mod threads", icon: <MessageSquare className="h-3.5 w-3.5" /> },
];

function money(value: number): string {
  return Number(value || 0).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function ReceiptThumbs({
  paths,
  devId,
  bucket,
}: {
  paths: string[];
  devId: string;
  bucket?: string;
}) {
  const [urls, setUrls] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    void Promise.all(paths.map((path) => resolveReceiptUrl(path, devId, bucket))).then(
      (resolved) => {
        if (!cancelled) setUrls(resolved.filter((url): url is string => Boolean(url)));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [paths.join("|"), devId, bucket]); // eslint-disable-line react-hooks/exhaustive-deps

  if (urls.length === 0) return null;

  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {urls.map((url, index) => (
        <a
          key={url}
          href={url}
          target="_blank"
          rel="noreferrer"
          className="block overflow-hidden rounded-lg border border-white/10 bg-black/30 transition hover:border-accent/50"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={url} alt={`Receipt ${index + 1}`} className="h-16 w-16 object-cover" />
        </a>
      ))}
    </div>
  );
}

export function ModerationMonetizationPanel() {
  const { showToast } = useToast();
  const [tab, setTab] = useState<PanelTab>("applications");
  const [state, setState] = useState<State>({
    developers: [],
    payouts: [],
    thread: [],
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const token = await moderationToken();
      if (!token) {
        setError("Sign in again to load monetization data.");
        return;
      }
      const response = await fetch("/api/moderation/monetization", {
        headers: { Authorization: `Bearer ${token}` },
      });
      const result = (await response.json().catch(() => null)) as
        | (State & { ok?: boolean; error?: string })
        | null;

      if (!response.ok || !result?.ok) {
        setError(result?.error ?? "Could not load monetization data.");
      } else {
        setState({
          developers: result.developers ?? [],
          payouts: result.payouts ?? [],
          thread: result.thread ?? [],
        });
      }
    } catch {
      setError("Could not load monetization data. Try again.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const applications = state.developers.filter(
    (dev) => dev.monetization_status === "requested",
  );
  const monetized = state.developers.filter(
    (dev) => dev.monetization_status === "approved",
  );

  async function postAction(
    payload: Record<string, unknown>,
    successMessage: string,
    busyKey = "action",
  ) {
    setBusyId(busyKey);
    try {
      const token = await moderationToken();
      if (!token) {
        showToast("Sign in again.", "error");
        return false;
      }
      const response = await fetch("/api/moderation/monetization", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      });
      const result = (await response.json().catch(() => null)) as
        | { ok?: boolean; warning?: string | null; error?: string }
        | null;

      if (!response.ok || !result?.ok) {
        showToast(result?.error ?? "Action failed.", "error");
        return false;
      }
      showToast(result.warning ?? successMessage, result.warning ? "info" : "success");
      await load();
      return true;
    } catch {
      showToast("Action failed. Try again.", "error");
      return false;
    } finally {
      setBusyId(null);
    }
  }

  async function handleStatus(
    dev: MonetizationDevRow,
    action: "approve" | "unmonetize" | "reject",
  ) {
    const confirmed = await confirmDialog({
      title:
        action === "approve"
          ? `Approve @${dev.username}?`
          : action === "unmonetize"
            ? `Remove monetization for @${dev.username}?`
            : `Reject @${dev.username}?`,
      message:
        action === "approve"
          ? "They will gain access to the Studio Moderation inbox and receive a terms + tax notice email (if within the monthly email cap)."
          : action === "unmonetize"
            ? "Their Studio Moderation inbox and receipt uploads will be turned off immediately."
            : "Their monetization request will be marked rejected.",
      confirmLabel: action === "unmonetize" ? "Unmonetize" : "Continue",
      tone: action === "unmonetize" ? "danger" : "default",
    });
    if (!confirmed) return;
    await postAction(
      { action, devId: dev.id },
      action === "approve" ? "Developer approved." : "Monetization updated.",
      `${action}:${dev.id}`,
    );
  }

  return (
    <div className="mt-8">
      <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.06] pb-3">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            aria-pressed={tab === item.id}
            className={`flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-semibold transition-colors ${
              tab === item.id
                ? "border-accent/50 bg-accent/10 text-accent"
                : "border-white/[0.08] bg-white/[0.03] text-slate-300 hover:border-white/20 hover:text-white"
            }`}
          >
            {item.icon}
            {item.label}
          </button>
        ))}
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="ml-auto rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-slate-300 transition hover:text-white disabled:opacity-50"
        >
          Refresh
        </button>
      </div>

      {error && (
        <div className="mt-4 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
          {error}
        </div>
      )}

      {loading ? (
        <div className="mt-10 flex justify-center py-20">
          <Loader className="h-6 w-6 animate-spin text-accent" />
        </div>
      ) : tab === "applications" ? (
        <div className="mt-5 space-y-3">
          {applications.length === 0 ? (
            <EmptyCard title="No applications" text="No pending monetization requests right now." />
          ) : (
            applications.map((dev) => (
              <div
                key={dev.id}
                className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-white">
                      @{dev.username}
                      {dev.is_founding_dev && (
                        <span className="rounded-md border border-amber-400/40 bg-amber-400/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-200">
                          Founding Dev #{dev.founding_dev_number}
                        </span>
                      )}
                    </p>
                    <p className="mt-1 text-xs text-slate-400">
                      {dev.total_plays.toLocaleString("en-US")} plays ·{" "}
                      {Math.floor(dev.total_active_seconds / 60).toLocaleString("en-US")} min ·{" "}
                      {dev.requested_at ? formatReceiptDate(dev.requested_at) : "Requested"}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busyId !== null}
                      onClick={() => void handleStatus(dev, "approve")}
                      className="rounded-xl bg-accent px-3.5 py-2 text-xs font-semibold text-[#04120a] transition hover:brightness-110 disabled:opacity-50"
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      disabled={busyId !== null}
                      onClick={() => void handleStatus(dev, "reject")}
                      className="rounded-xl border border-white/10 bg-white/5 px-3.5 py-2 text-xs font-medium text-slate-300 transition hover:text-white disabled:opacity-50"
                    >
                      Reject
                    </button>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      ) : tab === "monetized" ? (
        <div className="mt-5 space-y-3">
          {monetized.length === 0 ? (
            <EmptyCard title="No monetized developers" text="Approve an application to get started." />
          ) : (
            monetized.map((dev) => (
              <div
                key={dev.id}
                className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-white">
                      @{dev.username}
                      {dev.is_founding_dev && (
                        <span className="rounded-md border border-amber-400/40 bg-amber-400/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-200">
                          Founding Dev #{dev.founding_dev_number}
                        </span>
                      )}
                    </p>
                    <p className="mt-1 text-xs text-slate-400">
                      Balance {money(dev.balance)} · {dev.total_plays.toLocaleString("en-US")} plays
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={busyId !== null}
                    onClick={() => void handleStatus(dev, "unmonetize")}
                    className="flex items-center gap-1.5 rounded-xl border border-rose-400/30 bg-rose-400/10 px-3.5 py-2 text-xs font-semibold text-rose-200 transition hover:bg-rose-400/20 disabled:opacity-50"
                  >
                    <ShieldOff className="h-3.5 w-3.5" />
                    Unmonetize
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      ) : tab === "payouts" ? (
        <div className="mt-5">
          <PayoutForm
            developers={monetized}
            busy={busyId !== null}
            onSubmit={async (payload) =>
              postAction(
                { action: "log_payout", ...payload },
                "Payout recorded.",
                "log_payout",
              )
            }
          />
          <div className="mt-5 space-y-3">
            {state.payouts.length === 0 ? (
              <EmptyCard title="No payouts logged" text="Record a manual payout above." />
            ) : (
              state.payouts.map((payout) => {
                const dev = state.developers.find((row) => row.id === payout.devId);
                return (
                  <div
                    key={payout.id}
                    className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-4"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <p className="text-sm font-semibold text-white">
                          @{dev?.username ?? "developer"}
                        </p>
                        <p className="mt-1 text-[11px] text-slate-500">
                          {formatReceiptDate(payout.createdAt)}
                          {payout.note ? ` · ${payout.note}` : ""}
                        </p>
                      </div>
                      <div className="text-right">
                        <span className="text-sm font-semibold text-accent">
                          {money(payout.netPaidAmount ?? payout.amount)}
                        </span>
                        <p className="text-[10px] text-slate-500">
                          {payout.status} · gross {money(payout.grossAmount)} · tax{" "}
                          {money(payout.taxWithheldAmount)}
                        </p>
                      </div>
                    </div>
                    <ReceiptThumbs
                      paths={payout.receiptPaths}
                      devId={payout.devId}
                      bucket={PAYOUT_BUCKET}
                    />
                  </div>
                );
              })
            )}
          </div>
        </div>
      ) : (
        <ThreadPanel
          developers={state.developers}
          entries={state.thread}
          busy={busyId !== null}
          onSend={async (payload) =>
            postAction({ action: "reply", ...payload }, "Message sent.", "reply")
          }
        />
      )}
    </div>
  );
}

function EmptyCard({ title, text }: { title: string; text: string }) {
  return (
    <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-8 text-center">
      <p className="text-sm font-semibold text-white">{title}</p>
      <p className="mt-1 text-xs text-slate-400">{text}</p>
    </div>
  );
}

function PayoutForm({
  developers,
  busy,
  onSubmit,
}: {
  developers: MonetizationDevRow[];
  busy: boolean;
  onSubmit: (payload: {
    devId: string;
    amount?: number;
    taxJurisdiction?: string;
    taxRate?: number;
    externalTxRef?: string;
    note: string;
    receipts: string[];
  }) => Promise<boolean>;
}) {
  const { showToast } = useToast();
  const [devId, setDevId] = useState("");
  const [amount, setAmount] = useState("");
  const [taxJurisdiction, setTaxJurisdiction] = useState("");
  const [taxRate, setTaxRate] = useState("");
  const [externalTxRef, setExternalTxRef] = useState("");
  const [note, setNote] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [uploading, setUploading] = useState(false);

  const selected = developers.find((dev) => dev.id === devId);

  async function submit() {
    if (!devId || !amount || busy || uploading) return;
    setUploading(true);
    try {
      let receipts: string[] = [];
      if (files.length > 0) {
        const upload = await uploadReceipts(devId, files, {
          kind: "payout_receipt",
        });
        if (upload.error) {
          showToast(upload.error, "error");
          return;
        }
        receipts = upload.paths;
      }
      const ok = await onSubmit({
        devId,
        amount: Number(amount),
        taxJurisdiction,
        taxRate: taxRate === "" ? 0 : Number(taxRate) / 100,
        externalTxRef,
        note,
        receipts,
      });
      if (ok) {
        setAmount("");
        setNote("");
        setExternalTxRef("");
        setFiles([]);
      }
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5">
      <div className="flex items-center gap-2 text-sm font-semibold text-white">
        <BadgeDollarSign className="h-4 w-4 text-accent" />
        Log manual payout
      </div>
      <p className="mt-1 text-[11px] text-slate-500">
        The 35/65 split is calculated pre-tax. Withholding tax and fees are
        applied here at payout time per the developer&apos;s country; payouts are
        subject to review/adjustment. Minimum payout is $50.
      </p>

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <label className="text-xs text-slate-300">
          Developer
          <select
            value={devId}
            onChange={(event) => setDevId(event.target.value)}
            className="mt-1.5 h-10 w-full rounded-xl border border-white/10 bg-[#0b1220] px-3 text-sm text-white"
          >
            <option value="">Choose a monetized developer</option>
            {developers.map((dev) => (
              <option key={dev.id} value={dev.id}>
                @{dev.username} — {money(dev.balance)}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs text-slate-300">
          Amount (USD)
          <input
            type="number"
            min="0.01"
            step="0.01"
            max={selected ? selected.balance : undefined}
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            placeholder="50.00"
            className="mt-1.5 h-10 w-full rounded-xl border border-white/10 bg-[#0b1220] px-3 text-sm text-white"
          />
        </label>
      </div>

      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        <label className="text-xs text-slate-300">
          Tax jurisdiction
          <input
            type="text"
            maxLength={40}
            value={taxJurisdiction}
            onChange={(event) => setTaxJurisdiction(event.target.value)}
            placeholder="e.g. PK-FBR"
            className="mt-1.5 h-10 w-full rounded-xl border border-white/10 bg-[#0b1220] px-3 text-sm text-white"
          />
        </label>
        <label className="text-xs text-slate-300">
          Withholding tax (%)
          <input
            type="number"
            min="0"
            max="100"
            step="0.01"
            value={taxRate}
            onChange={(event) => setTaxRate(event.target.value)}
            placeholder="15"
            className="mt-1.5 h-10 w-full rounded-xl border border-white/10 bg-[#0b1220] px-3 text-sm text-white"
          />
        </label>
        <label className="text-xs text-slate-300">
          External transfer ref
          <input
            type="text"
            maxLength={200}
            value={externalTxRef}
            onChange={(event) => setExternalTxRef(event.target.value)}
            placeholder="Bank / Payoneer ref"
            className="mt-1.5 h-10 w-full rounded-xl border border-white/10 bg-[#0b1220] px-3 text-sm text-white"
          />
        </label>
      </div>

      <label className="mt-3 block text-xs text-slate-300">
        Note (optional)
        <input
          type="text"
          maxLength={2000}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder="Bank reference or payout method"
          className="mt-1.5 h-10 w-full rounded-xl border border-white/10 bg-[#0b1220] px-3 text-sm text-white"
        />
      </label>

      <label className="mt-3 flex w-fit cursor-pointer items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs text-slate-300 transition hover:text-white">
        <ImagePlus className="h-4 w-4 text-accent" />
        Attach receipt (images or PDF, to payout-receipts)
        <input
          type="file"
          accept="image/jpeg,image/png,image/webp,application/pdf"
          multiple
          className="hidden"
          onChange={(event) => setFiles(Array.from(event.target.files ?? []).slice(0, 10))}
        />
      </label>
      {files.length > 0 && (
        <p className="mt-1.5 text-[11px] text-slate-400">{files.length} file(s) selected</p>
      )}

      <button
        type="button"
        disabled={!devId || !amount || busy || uploading}
        onClick={() => void submit()}
        className="mt-4 flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-accent text-sm font-semibold text-[#04120a] transition hover:brightness-110 disabled:opacity-40"
      >
        {uploading ? <Loader className="h-4 w-4 animate-spin" /> : <Receipt className="h-4 w-4" />}
        {uploading ? "Uploading…" : "Record payout"}
      </button>
    </div>
  );
}

function ThreadPanel({
  developers,
  entries,
  busy,
  onSend,
}: {
  developers: MonetizationDevRow[];
  entries: MonetizationThreadEntry[];
  busy: boolean;
  onSend: (payload: {
    devId: string;
    text: string;
    receipts: string[];
  }) => Promise<boolean>;
}) {
  const { showToast } = useToast();
  const [devId, setDevId] = useState("");
  const [text, setText] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [uploading, setUploading] = useState(false);

  const visible = entries.filter((entry) => entry.devId === devId);
  const selected = developers.find((dev) => dev.id === devId);

  async function send() {
    if (!devId || (!text && files.length === 0) || busy || uploading) return;
    setUploading(true);
    try {
      let receipts: string[] = [];
      if (files.length > 0) {
        const threadId = visible.find((entry) => entry.threadId)?.threadId ?? "";
        if (!threadId) {
          showToast("Send a message first to open a support thread, then attach images.", "info");
          return;
        }
        const upload = await uploadReceipts(devId, files, {
          kind: "mod_support",
          threadId,
        });
        if (upload.error) {
          showToast(upload.error, "error");
          return;
        }
        receipts = upload.paths;
      }
      const ok = await onSend({ devId, text, receipts });
      if (ok) {
        setText("");
        setFiles([]);
      }
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="mt-5 grid gap-5 lg:grid-cols-[240px_1fr]">
      <div className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-3">
        <p className="px-2 py-1 text-xs font-semibold text-slate-300">Developers</p>
        <div className="mt-2 space-y-1">
          {developers.length === 0 ? (
            <p className="px-2 py-2 text-xs text-slate-500">No developers yet.</p>
          ) : (
            developers.map((dev) => (
              <button
                key={dev.id}
                type="button"
                onClick={() => setDevId(dev.id)}
                className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs transition ${
                  devId === dev.id
                    ? "bg-accent/10 text-accent"
                    : "text-slate-300 hover:bg-white/5"
                }`}
              >
                <span className="truncate">@{dev.username}</span>
                <span className="text-[10px] opacity-70">{dev.monetization_status}</span>
              </button>
            ))
          )}
        </div>
      </div>

      <div className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5">
        {!devId ? (
          <EmptyCard title="Choose a developer" text="Open a dev-mod thread to view messages and receipts." />
        ) : (
          <>
            <p className="text-sm font-semibold text-white">
              Thread with @{selected?.username ?? "developer"}
            </p>
            <div className="mt-4 max-h-96 space-y-3 overflow-y-auto pr-1">
              {visible.length === 0 ? (
                <p className="text-xs text-slate-500">No messages in this thread yet.</p>
              ) : (
                visible.map((entry) => (
                  <div
                    key={entry.id}
                    className={`rounded-xl border p-3 ${
                      entry.authorRole === "mod"
                        ? "border-accent/20 bg-accent/5"
                        : "border-white/10 bg-black/20"
                    }`}
                  >
                    <div className="flex items-center justify-between text-[11px] text-slate-400">
                      <span className="font-semibold text-slate-200">
                        {entry.authorRole === "mod" ? "Moderation" : `@${selected?.username ?? "developer"}`}
                      </span>
                      <span>{formatReceiptDate(entry.createdAt)}</span>
                    </div>
                    {entry.text && (
                      <p className="mt-1.5 whitespace-pre-wrap text-xs text-slate-200">
                        {entry.text}
                      </p>
                    )}
                    <ReceiptThumbs
                      paths={entry.receipts}
                      devId={entry.devId}
                      bucket={entry.receiptBucket}
                    />
                  </div>
                ))
              )}
            </div>

            <textarea
              rows={3}
              maxLength={2000}
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder="Write a reply to this developer…"
              className="mt-4 w-full rounded-xl border border-white/10 bg-[#0b1220] p-3 text-sm text-white placeholder:text-slate-500"
            />
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-slate-300 transition hover:text-white">
                <ImagePlus className="h-4 w-4 text-accent" />
                Attach images
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  multiple
                  className="hidden"
                  onChange={(event) => setFiles(Array.from(event.target.files ?? []).slice(0, 10))}
                />
              </label>
              <button
                type="button"
                disabled={busy || uploading || (!text && files.length === 0)}
                onClick={() => void send()}
                className="flex h-9 items-center gap-2 rounded-xl bg-accent px-4 text-xs font-semibold text-[#04120a] transition hover:brightness-110 disabled:opacity-40"
              >
                {uploading ? <Loader className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                {uploading ? "Uploading…" : "Send"}
              </button>
            </div>
            {files.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-2">
                {files.map((file, index) => (
                  <span
                    key={`${file.name}-${index}`}
                    className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-[10px] text-slate-300"
                  >
                    {file.name.slice(0, 24)}
                    <button
                      type="button"
                      onClick={() => setFiles((current) => current.filter((_, i) => i !== index))}
                      aria-label="Remove attachment"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
