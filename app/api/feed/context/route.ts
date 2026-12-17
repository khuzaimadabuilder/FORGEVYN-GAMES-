/**
 * GET /api/feed/context
 *
 * Returns the visitor's coarse geo + locale hints for feed personalization.
 * Country comes from the edge/CDN headers (Cloudflare Workers `cf-ipcountry`
 * or Vercel `x-vercel-ip-country`) so the browser never has to ask for
 * location permission. No IP address is stored.
 */

function cleanCountry(value: string | null): string | null {
  const code = (value ?? "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code) || code === "XX" || code === "T1") return null;
  return code;
}

function cleanLocale(value: string | null): string | null {
  const first = (value ?? "").split(",")[0]?.trim() ?? "";
  if (!first) return null;
  return first.slice(0, 20);
}

export async function GET(request: Request) {
  const headers = request.headers;

  const country = cleanCountry(
    headers.get("cf-ipcountry") ??
      headers.get("x-vercel-ip-country") ??
      headers.get("x-country-code"),
  );

  const locale = cleanLocale(headers.get("accept-language"));
  const timezone = headers.get("cf-timezone")?.trim().slice(0, 60) || null;

  return Response.json(
    { country, locale, timezone },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
