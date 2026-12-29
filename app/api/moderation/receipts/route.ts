import { createClient } from "@supabase/supabase-js";
import { getAdminSupabase } from "@/lib/supabase/admin";
import { needsAssuranceStepUp } from "@/lib/auth-aal";
import { dailyReceiptCount, receiptBelongsToDev } from "@/lib/moderation/monetization";

/**
 * Receipt image contract for the Studio ↔ Moderation payout inbox.
 *
 * POST  multipart/form-data { devId: uuid, files: File[] }
 *   - Approved developers: max 3 images per UTC day.
 *   - Moderators: unlimited daily images (max 10 per request).
 *   - JPEG / PNG / WebP only, <= 5 MB each.
 *   - Stored in the private `moderation-receipts` Supabase Storage bucket.
 *
 * GET   /api/moderation/receipts?path=<storagePath>&devId=<uuid>
 *   - Returns a short-lived signed URL for moderators or the owning developer.
 *
 * Server-side checks here are authoritative for this Worker. Antigravity must
 * add the durable receipt_uploads table / check_receipt_quota() RPC so the cap
 * holds atomically across isolates and future workers.
 */

const BUCKET = "moderation-receipts";
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const DEV_DAILY_LIMIT = 3;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ALLOWED_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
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

  if (!path || !UUID_RE.test(devId) || path.includes("..")) {
    return Response.json({ error: "Invalid receipt path." }, { status: 400 });
  }

  let allowed = auth.isModerator;

  if (!allowed && auth.user.id === devId) {
    const { data: dev } = await auth.supabase
      .from("developer_profiles")
      .select("monetization_status")
      .eq("id", devId)
      .maybeSingle();
    allowed =
      dev?.monetization_status === "approved" &&
      (await receiptBelongsToDev(getAdminSupabase(), devId, path));
  }

  if (!allowed) {
    return Response.json({ error: "You cannot view this receipt." }, { status: 403 });
  }

  const { data, error } = await getAdminSupabase()
    .storage.from(BUCKET)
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
  if (!UUID_RE.test(devId)) {
    return Response.json({ error: "Choose a developer first." }, { status: 400 });
  }

  if (!auth.isModerator && auth.user.id !== devId) {
    return Response.json({ error: "You cannot upload for this developer." }, { status: 403 });
  }

  if (!auth.isModerator) {
    const { data: dev } = await auth.supabase
      .from("developer_profiles")
      .select("monetization_status")
      .eq("id", devId)
      .maybeSingle();

    if (dev?.monetization_status !== "approved") {
      return Response.json(
        { error: "Only monetized developers can attach payout receipts." },
        { status: 403 },
      );
    }
  }

  const files = form.getAll("files").filter((item): item is File => item instanceof File);
  const maxPerRequest = auth.isModerator ? 10 : DEV_DAILY_LIMIT;

  if (files.length === 0 || files.length > maxPerRequest) {
    return Response.json(
      { error: `Attach 1 to ${maxPerRequest} image${maxPerRequest > 1 ? "s" : ""}.` },
      { status: 400 },
    );
  }

  if (!auth.isModerator) {
    const used = await dailyReceiptCount(getAdminSupabase(), devId);
    if (used + files.length > DEV_DAILY_LIMIT) {
      return Response.json(
        { error: `You can attach up to ${DEV_DAILY_LIMIT} receipt images per day.` },
        { status: 429 },
      );
    }
  }

  const admin = getAdminSupabase();
  const now = new Date();
  const folder = `${devId}/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const paths: string[] = [];

  for (const file of files) {
    const ext = ALLOWED_TYPES[file.type];
    if (!ext || file.size === 0 || file.size > MAX_FILE_BYTES) {
      return Response.json(
        { error: "Only JPEG, PNG or WebP images up to 5 MB are allowed." },
        { status: 400 },
      );
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!hasValidMagicBytes(bytes, file.type)) {
      return Response.json({ error: "One of the files is not a valid image." }, { status: 400 });
    }

    const path = `${folder}/${crypto.randomUUID()}.${ext}`;
    const { error } = await admin.storage
      .from(BUCKET)
      .upload(path, bytes, { contentType: file.type, upsert: false });

    if (error) {
      return Response.json(
        { error: "Receipt storage is not set up yet. Ask the admin to create the private moderation-receipts bucket." },
        { status: 503 },
      );
    }

    paths.push(path);
  }

  return Response.json({ ok: true, paths });
}
