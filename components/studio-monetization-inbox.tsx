"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ImagePlus,
  Loader,
  Lock,
  MessageSquare,
  Receipt,
  Send,
  X,
} from "lucide-react";
import { useToast } from "@/components/toast";
import {
  formatReceiptDate,
  moderationToken,
  resolveReceiptUrl,
  uploadReceipts,
} from "@/lib/moderation/client";
import { PAYOUT_BUCKET, SUPPORT_BUCKET } from "@/lib/moderation/monetization";
import type {
  MonetizationThreadEntry,
  PayoutLogEntry,
} from "@/lib/moderation/monetization";

type InboxData = {
  thread: MonetizationThreadEntry[];
  payouts: PayoutLogEntry[];
};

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

export function StudioMonetizationInbox({
  devId,
  approved,
}: {
  devId: string;
  approved: boolean;
}) {
  const { showToast } = useToast();
  const [data, setData] = useState<InboxData>({ thread: [], payouts: [] });
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState("");
  const [files, setFiles] = useState<File[]>([]);

  const load = useCallback(async () => {
    if (!approved) return;
    setLoading(true);
    try {
      const token = await moderationToken();
      if (!token) return;
      const response = await fetch("/api/studio/monetization-inbox", {
        headers: { Authorization: `Bearer ${token}` },
      });
      const result = (await response.json().catch(() => null)) as
        | (InboxData & { ok?: boolean; error?: string })
        | null;
      if (response.ok && result?.ok) {
        setData({ thread: result.thread ?? [], payouts: result.payouts ?? [] });
      }
    } finally {
      setLoading(false);
    }
  }, [approved]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  if (!approved) {
    return (
      <div className="mt-8 rounded-2xl border border-white/[0.08] bg-white/[0.03] p-8 text-center">
        <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-white/10 bg-white/5 text-slate-400">
          <Lock className="h-5 w-5" />
        </span>
        <h2 className="mt-4 text-lg font-semibold text-white">Monetized developers only</h2>
        <p className="mt-2 text-xs text-slate-400">
          Your account is not approved for monetization yet, so you cannot message
          moderation or attach payout receipts.
        </p>
      </div>
    );
  }

  async function send() {
    if (busy || (!text && files.length === 0)) return;
    setBusy(true);
    try {
      let receipts: string[] = [];
      if (files.length > 0) {
        const threadId =
          data.thread.find((entry) => entry.threadId)?.threadId ?? undefined;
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
      const token = await moderationToken();
      if (!token) return;
      const response = await fetch("/api/studio/monetization-inbox", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          text,
          receipts,
          threadId: data.thread.find((entry) => entry.threadId)?.threadId,
        }),
      });
      const result = (await response.json().catch(() => null)) as
        | { ok?: boolean; error?: string }
        | null;
      if (!response.ok || !result?.ok) {
        showToast(result?.error ?? "Could not send your message.", "error");
        return;
      }
      setText("");
      setFiles([]);
      showToast("Message sent to moderation.", "success");
      await load();
    } catch {
      showToast("Could not send your message. Try again.", "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-8 grid gap-6 lg:grid-cols-[1.4fr_1fr]">
      <section className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5">
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <MessageSquare className="h-4 w-4 text-accent" />
          Moderation inbox
        </div>
        <p className="mt-1 text-[11px] text-slate-500">
          Private thread with moderators for payout questions and receipts. You
          can attach up to 3 images per day.
        </p>

        <div className="mt-4 max-h-[420px] space-y-3 overflow-y-auto pr-1">
          {loading ? (
            <div className="flex justify-center py-10">
              <Loader className="h-5 w-5 animate-spin text-accent" />
            </div>
          ) : data.thread.length === 0 ? (
            <p className="text-xs text-slate-500">No messages yet.</p>
          ) : (
            data.thread.map((entry) => (
              <div
                key={entry.id}
                className={`rounded-xl border p-3 ${
                  entry.authorRole === "dev"
                    ? "border-accent/20 bg-accent/5"
                    : "border-white/10 bg-black/20"
                }`}
              >
                <div className="flex items-center justify-between text-[11px] text-slate-400">
                  <span className="font-semibold text-slate-200">
                    {entry.authorRole === "dev" ? "You" : "Moderation"}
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
                  devId={devId}
                  bucket={entry.receiptBucket ?? SUPPORT_BUCKET}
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
          placeholder="Message moderation…"
          className="mt-4 w-full rounded-xl border border-white/10 bg-[#0b1220] p-3 text-sm text-white placeholder:text-slate-500"
        />
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-slate-300 transition hover:text-white">
            <ImagePlus className="h-4 w-4 text-accent" />
            Attach receipts
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              className="hidden"
              onChange={(event) => setFiles(Array.from(event.target.files ?? []).slice(0, 3))}
            />
          </label>
          <button
            type="button"
            disabled={busy || (!text && files.length === 0)}
            onClick={() => void send()}
            className="flex h-9 items-center gap-2 rounded-xl bg-accent px-4 text-xs font-semibold text-[#04120a] transition hover:brightness-110 disabled:opacity-40"
          >
            {busy ? <Loader className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
            {busy ? "Sending…" : "Send"}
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
      </section>

      <section className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-5">
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <Receipt className="h-4 w-4 text-accent" />
          Payout history
        </div>
        <p className="mt-1 text-[11px] text-slate-500">
          The 35/65 split is calculated pre-tax. Taxes are withheld at payout time
          based on your country; payouts are subject to review and adjustment.
        </p>
        <div className="mt-4 space-y-2">
          {data.payouts.length === 0 ? (
            <p className="text-xs text-slate-500">No payouts recorded yet.</p>
          ) : (
            data.payouts.map((payout) => (
              <div
                key={payout.id}
                className="rounded-xl border border-white/[0.06] bg-black/20 p-3"
              >
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-slate-400">
                    {formatReceiptDate(payout.createdAt)}
                  </span>
                  <div className="text-right">
                    <span className="text-sm font-semibold text-accent">
                      ${(payout.netPaidAmount ?? payout.amount).toFixed(2)}
                    </span>
                    <p className="text-[10px] text-slate-500">
                      {payout.status} · gross ${payout.grossAmount.toFixed(2)} · tax{" "}
                      ${payout.taxWithheldAmount.toFixed(2)}
                    </p>
                  </div>
                </div>
                {payout.note && (
                  <p className="mt-1 text-[11px] text-slate-400">{payout.note}</p>
                )}
                <ReceiptThumbs
                  paths={payout.receiptPaths}
                  devId={devId}
                  bucket={PAYOUT_BUCKET}
                />
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
