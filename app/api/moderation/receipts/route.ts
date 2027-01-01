import { createClient } from "@supabase/supabase-js";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { needsAssuranceStepUp } from "@/lib/auth-aal";
import {
  dailyReceiptCount,
  PAYOUT_BUCKET,
  receiptBelongsToDev,
  SUPPORT_BUCKET,
} from "@/lib/moderation/monetization";

/**
 * Private receipt / support image contract aligned with
 * supabase/monetization-foundation.sql.
 *
 * POST multipart/form-data:
 *   devId: uuid
 *   kind: "payout_receipt" | "mod_support"
 *   threadId: uuid (required for mod_support)
 *   files: File[]
 *
 *  - payout_receipt -> `payout-receipts` bucket (mods only, <=10 MiB,
 *                      jpeg/png/webp/pdf)
 *  - mod_support    -> `mod-support-images` bucket, path
 *                      `<threadId>/<uploaderId>/<uuid>.<ext>` (<=5 MiB,
 *                      jpeg/png/webp). Approved devs: 3 images/UTC day,
 *                      enforced by get_my_mod_support_image_quota() RPC;
 *                      moderators: unlimited.
 *
 * GET /api/moderation/receipts?path=...&devId=...&bucket=...
 *   Returns a 15-minute signed URL only to a moderator or the owning dev.
 */

const MAX_SUPPORT_BYTES = 5 * 1024 * 1024;
const MAX_PAYOUT_BYTES = 10 * 1024 * 1024;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const IMAGE_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};
const PAYOUT_TYPES: Record<string, string> = {
  ...IMAGE_TYPES,
  "application/pdf": "pdf",
};

function hasValidMagicBytes(bytes: Uint8Array, type: string): boolean {
  if (type === "image/jpeg") {
    return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (type === "image/png") {
    return (
      bytes.length > 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47
    );
  }
  if (type === "image/webp") {
    return (
      bytes.length > 12 &&
      String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
      String.fromCharCode(...bytes.slice(8, 12)) === "WEBP"
    );
  }
  if (type === "application/pdf") {
    return bytes.length > 4 && String.fromCharCode(...bytes.slice(0, 4)) === "%PDF";
  }
  return false;
}

async function authorizedCaller(token: string) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  if (!url || !key) {
    return { error: Response.json({ error: "Supabase is not configured." }, { status: 500 }) };
  }

  const supabase = createClient(url, key, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser(token);

  if (userError || !user) {
    return { error: Response.json({ error: "Sign in again." }, { status: 401 }) };
  }

  const { data: isModerator } = await supabase.rpc("is_moderator");

  if (isModerator && needsAssuranceStepUp(token)) {
    return {
      error: Response.json(
        { error: "Two-factor verification is required for moderator actions." },
        { status: 403 },
      ),
    };
  }

  return { supabase, user, isModerator: Boolean(isModerator) };
}

export async function GET(request: Request) {
  const token = (request.headers.get("authorization") ?? "")
    .replace(/^Bearer\s+/i, "")
    .trim();
  if (!token) return Response.json({ error: "Sign in again." }, { status: 401 });

  const auth = await authorizedCaller(token);
  if ("error" in auth) return auth.error;

  const url = new URL(request.url);
  const path = url.searchParams.get("path") ?? "";
  const devId = url.searchParams.get("devId") ?? "";
  const bucket =
    url.searchParams.get("bucket") === PAYOUT_BUCKET
      ? PAYOUT_BUCKET
      : SUPPORT_BUCKET;

  if (!path || !UUID_RE.test(devId) || path.includes("..")) {
    return Response.json({ error: "Invalid receipt path." }, { status: 400 });
  }

  const admin = getAdminSupabase();
  let allowed = auth.isModerator;

  if (!allowed && auth.user.id === devId) {
    const { data: dev } = await auth.supabase
      .from("developer_profiles")
      .select("is_monetized, monetization_status")
      .eq("id", devId)
      .maybeSingle();

    const approved =
      Boolean(dev?.is_monetized) || dev?.monetization_status === "approved";

    if (approved) {
      if (bucket === PAYOUT_BUCKET) {
        const { data: payout } = await admin
          .from("payouts")
          .select("id")
          .eq("creator_id", devId)
          .eq("receipt_storage_path", path)
          .maybeSingle();
        allowed = Boolean(payout) || (await receiptBelongsToDev(admin, devId, path));
      } else {
        allowed = await receiptBelongsToDev(admin, devId, path);
      }
    }
  }

  if (!allowed) {
    return Response.json({ error: "You cannot view this receipt." }, { status: 403 });
  }

  const { data, error } = await admin.storage
    .from(bucket)
    .createSignedUrl(path, 900);

  if (error || !data?.signedUrl) {
    return Response.json(
      { error: "Receipt storage is not set up yet." },
      { status: 503 },
    );
  }

  return Response.json({ ok: true, url: data.signedUrl });
}

export async function POST(request: Request) {
  const token = (request.headers.get("authorization") ?? "")
    .replace(/^Bearer\s+/i, "")
    .trim();
  if (!token) return Response.json({ error: "Sign in again." }, { status: 401 });

  const auth = await authorizedCaller(token);
  if ("error" in auth) return auth.error;

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return Response.json({ error: "Invalid upload." }, { status: 400 });
  }

  const devId = String(form.get("devId") ?? "");
  const kind =
    String(form.get("kind") ?? "mod_support") === "payout_receipt"
      ? "payout_receipt"
      : "mod_support";
  const threadId = String(form.get("threadId") ?? "");

  if (!UUID_RE.test(devId)) {
    return Response.json({ error: "Choose a developer first." }, { status: 400 });
  }
  if (kind === "mod_support" && !UUID_RE.test(threadId)) {
    return Response.json({ error: "A support thread is required." }, { status: 400 });
  }
  if (kind === "payout_receipt" && !auth.isModerator) {
    return Response.json(
      { error: "Only moderators can attach payout receipts." },
      { status: 403 },
    );
  }
  if (!auth.isModerator && auth.user.id !== devId) {
    return Response.json({ error: "You cannot upload for this developer." }, { status: 403 });
  }

  const admin = getAdminSupabase();
  let quotaRemaining: number | null = null;

  if (!auth.isModerator) {
    const { data: dev } = await auth.supabase
      .from("developer_profiles")
      .select("is_monetized, monetization_status")
      .eq("id", devId)
      .maybeSingle();

    const approved =
      Boolean(dev?.is_monetized) || dev?.monetization_status === "approved";

    if (!approved) {
      return Response.json(
        { error: "Only monetized developers can attach support images." },
        { status: 403 },
      );
    }

    const { data: quotaData, error: quotaError } = await auth.supabase.rpc(
      "get_my_mod_support_image_quota",
    );
    quotaRemaining =
      !quotaError && quotaData && typeof quotaData.remaining === "number"
        ? quotaData.remaining
        : Math.max(0, 3 - (await dailyReceiptCount(admin, devId)));
  }

  const files = form.getAll("files").filter((item): item is File => item instanceof File);
  const maxPerRequest = auth.isModerator ? (kind === "payout_receipt" ? 10 : 10) : 3;
  const maxBytes = kind === "payout_receipt" ? MAX_PAYOUT_BYTES : MAX_SUPPORT_BYTES;
  const allowedTypes = kind === "payout_receipt" ? PAYOUT_TYPES : IMAGE_TYPES;

  if (files.length === 0 || files.length > maxPerRequest) {
    return Response.json(
      { error: `Attach 1 to ${maxPerRequest} file${maxPerRequest > 1 ? "s" : ""}.` },
      { status: 400 },
    );
  }

  if (!auth.isModerator && quotaRemaining !== null && files.length > quotaRemaining) {
    return Response.json(
      { error: `You can attach up to 3 images per UTC day (${quotaRemaining} left today).` },
      { status: 429 },
    );
  }

  const bucket = kind === "payout_receipt" ? PAYOUT_BUCKET : SUPPORT_BUCKET;
  const now = new Date();
  const paths: string[] = [];

  for (const file of files) {
    const ext = allowedTypes[file.type];
    if (!ext || file.size === 0 || file.size > maxBytes) {
      return Response.json(
        {
          error:
            kind === "payout_receipt"
              ? "Only JPEG, PNG, WebP or PDF up to 10 MB are allowed."
              : "Only JPEG, PNG or WebP images up to 5 MB are allowed.",
        },
        { status: 400 },
      );
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!hasValidMagicBytes(bytes, file.type)) {
      return Response.json({ error: "One of the files is not a valid file." }, { status: 400 });
    }

    // mod-support-images requires <thread_id>/<uploader_id>/<uuid>.<ext>
    const path =
      kind === "mod_support"
        ? `${threadId}/${auth.user.id}/${crypto.randomUUID()}.${ext}`
        : `${devId}/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}/${crypto.randomUUID()}.${ext}`;

    const { error } = await admin.storage
      .from(bucket)
      .upload(path, bytes, { contentType: file.type, upsert: false });

    if (error) {
      return Response.json(
        { error: `Could not upload to ${bucket}. Check that the private bucket exists.` },
        { status: 503 },
      );
    }

    paths.push(path);
  }

  return Response.json({ ok: true, paths, bucket });
}
