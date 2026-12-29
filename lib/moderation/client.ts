"use client";

import { supabase } from "@/lib/supabase/client";

export type ReceiptAttachment = {
  path: string;
  url: string;
};

export async function moderationToken(): Promise<string | null> {
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}

/** Uploads receipt images through the server-enforced quota contract. */
export async function uploadReceipts(
  devId: string,
  files: File[],
): Promise<{ paths: string[]; error?: string }> {
  const token = await moderationToken();
  if (!token) return { paths: [], error: "Sign in again." };

  const form = new FormData();
  form.append("devId", devId);
  for (const file of files) form.append("files", file);

  const response = await fetch("/api/moderation/receipts", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  const result = (await response.json().catch(() => null)) as
    | { ok?: boolean; paths?: string[]; error?: string }
    | null;

  if (!response.ok || !result?.ok || !result.paths) {
    return { paths: [], error: result?.error ?? "Could not upload receipts." };
  }
  return { paths: result.paths };
}

/** Resolves a private receipt path to a short-lived signed URL. */
export async function resolveReceiptUrl(
  path: string,
  devId: string,
): Promise<string | null> {
  const token = await moderationToken();
  if (!token) return null;

  const params = new URLSearchParams({ path, devId });
  const response = await fetch(`/api/moderation/receipts?${params.toString()}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const result = (await response.json().catch(() => null)) as
    | { ok?: boolean; url?: string }
    | null;

  return response.ok && result?.url ? result.url : null;
}

export function formatReceiptDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unknown";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}
