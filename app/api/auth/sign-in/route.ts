import { createClient } from "@supabase/supabase-js";
import { getAdminSupabase, hasAdminCredentials } from "@/lib/supabase/admin";

/**
 * POST /api/auth/sign-in
 *
 * Password sign-in with per-account lockout. The password is only forwarded to
 * Supabase and is never logged or stored. The email is hashed (SHA-256) before
 * any attempt row is written, and every failure returns the same message so the
 * response never reveals whether an email exists.
 *
 * Body: { email, password, captchaToken? }
 * Success: { accessToken, refreshToken } (the browser sets the session itself)
 */

const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 10;

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function clientIp(request: Request): string | null {
  const header =
    request.headers.get("cf-connecting-ip") ??
    request.headers.get("x-real-ip") ??
    request.headers.get("x-forwarded-for")?.split(",")[0];
  const value = header?.trim();
  return value ? value.slice(0, 64) : null;
}

export async function POST(request: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  if (!url || !key) {
    return Response.json(
      { error: "Sign-in is not configured on the server." },
      { status: 500 },
    );
  }

  const body = (await request.json().catch(() => null)) as
    | { email?: unknown; password?: unknown; captchaToken?: unknown }
    | null;

  const email =
    typeof body?.email === "string" ? body.email.trim().slice(0, 320) : "";
  const password =
    typeof body?.password === "string" ? body.password.slice(0, 200) : "";
  const captchaToken =
    typeof body?.captchaToken === "string" ? body.captchaToken : undefined;

  if (!email || !password) {
    return Response.json(
      { error: "Enter your email and password." },
      { status: 400 },
    );
  }

  const emailHash = await sha256Hex(email.toLowerCase());
  const ip = clientIp(request);
  const admin = hasAdminCredentials() ? getAdminSupabase() : null;

  if (admin) {
    const since = new Date(Date.now() - WINDOW_MS).toISOString();

    const { count } = await admin
      .from("login_attempts")
      .select("id", { count: "exact", head: true })
      .eq("email_hash", emailHash)
      .eq("succeeded", false)
      .gte("created_at", since);

    if ((count ?? 0) >= MAX_FAILURES) {
      const { data: oldest } = await admin
        .from("login_attempts")
        .select("created_at")
        .eq("email_hash", emailHash)
        .eq("succeeded", false)
        .gte("created_at", since)
        .order("created_at", { ascending: true })
        .limit(1)
        .maybeSingle();

      const retryAt = oldest?.created_at
        ? new Date(oldest.created_at as string).getTime() + WINDOW_MS
        : Date.now() + WINDOW_MS;
      const minutes = Math.max(1, Math.ceil((retryAt - Date.now()) / 60000));

      return Response.json(
        {
          error: `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`,
          retryAfterMinutes: minutes,
        },
        { status: 429 },
      );
    }
  }

  const supabase = createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password,
    options: captchaToken ? { captchaToken } : undefined,
  });

  if (admin) {
    const { error: recordError } = await admin.from("login_attempts").insert({
      email_hash: emailHash,
      ip,
      succeeded: !error,
    });

    if (recordError) {
      // Never include credentials or hashes in logs.
      console.warn("[forgevyn] Could not record sign-in attempt:", recordError.code);
    }
  }

  if (error || !data.session) {
    const message = error?.message ?? "";
    const isCaptcha = /captcha/i.test(message) || error?.code === "captcha_failed";

    return Response.json(
      {
        error: isCaptcha
          ? "Please complete the quick security check and try again."
          : "Incorrect email or password.",
      },
      { status: isCaptcha ? 400 : 401 },
    );
  }

  return Response.json(
    {
      accessToken: data.session.access_token,
      refreshToken: data.session.refresh_token,
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
