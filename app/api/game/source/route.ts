import { NextRequest } from "next/server";

/**
 * GET /api/game/source?url=...
 *
 * Fetches a URL-hosted game's HTML through a strict allowlist so it can be
 * rendered inline with the same 9:16 progress bridge as uploaded games.
 * No arbitrary external hosts are fetched and no secrets are exposed.
 */

const ALLOWED_HOSTS = new Set([
  "forgevyn.com",
  "www.forgevyn.com",
  "localhost",
  "127.0.0.1",
]);

const MAX_BYTES = 2 * 1024 * 1024;

export async function GET(request: NextRequest) {
  const raw = request.nextUrl.searchParams.get("url") ?? "";

  let target: URL;
  try {
    target = new URL(raw);
  } catch {
    return Response.json({ error: "Invalid game URL." }, { status: 400 });
  }

  if (
    (target.protocol !== "http:" && target.protocol !== "https:") ||
    !ALLOWED_HOSTS.has(target.hostname.toLowerCase())
  ) {
    return Response.json({ error: "That game host is not allowed." }, { status: 400 });
  }

  try {
    const response = await fetch(target.toString(), {
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) {
      return Response.json({ error: "This game could not be loaded." }, { status: 502 });
    }

    const html = await response.text();
    if (html.length > MAX_BYTES) {
      return Response.json({ error: "This game is too large to load." }, { status: 413 });
    }

    return new Response(html, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "private, no-store",
      },
    });
  } catch {
    return Response.json({ error: "This game could not be loaded right now." }, { status: 502 });
  }
}
