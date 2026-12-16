/**
 * Uptime probe for Cloudflare alerts / external monitors.
 * Returns 200 only when the Worker and the Supabase database are reachable.
 */
export async function GET() {
  const started = Date.now();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  let db = "ok";

  if (!url || !key) {
    db = "missing_config";
  } else {
    try {
      const response = await fetch(`${url}/rest/v1/profiles?select=id&limit=1`, {
        headers: { apikey: key, Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(5000),
      });

      if (!response.ok) db = `http_${response.status}`;
    } catch {
      db = "unreachable";
    }
  }

  return Response.json(
    {
      ok: db === "ok",
      service: "forgevyn",
      db,
      ms: Date.now() - started,
    },
    {
      status: db === "ok" ? 200 : 503,
      headers: { "cache-control": "no-store" },
    },
  );
}
