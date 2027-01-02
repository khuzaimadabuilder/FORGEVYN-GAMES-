/**
 * Server-only HMAC-signed Vignette session tokens.
 *
 * The client receives an opaque signed token that binds a feed ad slot to the
 * viewer, the up-to-6 server-verified game IDs, and the Monetag zone. Only the
 * server can mint or verify these tokens; no client-supplied point totals are
 * ever accepted.
 */

import { MONETAG_VIGNETTE_ZONE_ID } from "./config";

export type VignetteSession = {
  sid: string;
  uid: string | null;
  gids: string[];
  zoneId: string;
  iat: number;
  exp: number;
};

function secret(): string | null {
  return (
    process.env.SUPABASE_SECRET_KEY ??
    process.env.PUSH_DISPATCH_SECRET ??
    null
  );
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function hmac(body: string, keyMaterial: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(keyMaterial),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return base64Url(
    new Uint8Array(
      await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)),
    ),
  );
}

export async function signVignetteSession(
  session: Omit<VignetteSession, "zoneId">,
): Promise<string | null> {
  const signingSecret = secret();
  if (!signingSecret) return null;

  const payload: VignetteSession = {
    ...session,
    zoneId: MONETAG_VIGNETTE_ZONE_ID,
  };
  const body = base64Url(new TextEncoder().encode(JSON.stringify(payload)));
  return `${body}.${await hmac(body, signingSecret)}`;
}

export async function verifyVignetteSession(
  token: string,
): Promise<VignetteSession | null> {
  const signingSecret = secret();
  if (!signingSecret) return null;

  const parts = token.split(".");
  if (parts.length !== 2) return null;

  const [body, signature] = parts;
  const expected = await hmac(body, signingSecret);
  if (signature.length !== expected.length) return null;

  let a = 0;
  for (let i = 0; i < signature.length; i += 1) {
    a |= signature.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  if (a !== 0) return null;

  try {
    const json = new TextDecoder().decode(
      Uint8Array.from(atob(body.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
        c.charCodeAt(0),
      ),
    );
    const parsed = JSON.parse(json) as VignetteSession;
    if (
      typeof parsed.sid !== "string" ||
      !Array.isArray(parsed.gids) ||
      parsed.gids.length > 6 ||
      parsed.zoneId !== MONETAG_VIGNETTE_ZONE_ID ||
      typeof parsed.exp !== "number" ||
      parsed.exp < Math.floor(Date.now() / 1000)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
