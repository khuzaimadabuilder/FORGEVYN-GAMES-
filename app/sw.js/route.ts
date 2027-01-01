/**
 * GET /sw.js — ForgeVyn service worker served by the Worker route handler.
 *
 * Vinext's static-asset resolver only forwards a small allowlist of headers
 * from next.config.ts for public/ files, so /sw.js is served here to guarantee
 * no-store + CSP headers on Cloudflare Workers. `run_worker_first` in
 * wrangler.jsonc ensures this route wins over dist/client/sw.js.
 * Keep the script body identical to public/sw.js (clean backup copy).
 */

const SW_SCRIPT = `/* ForgeVyn service worker: web push + notification clicks. No third-party imports. */
const ICON = "/brand/forgevyn-icon-192.png";
const SOURCE = "forgevyn";

function internalUrl(value) {
  return typeof value === "string" &&
    value.startsWith("/") &&
    !value.startsWith("//")
    ? value
    : null;
}

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  let data = {};

  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : "" };
  }

  const url = data.source === SOURCE ? internalUrl(data.url) : null;
  const title = url ? data.title || "ForgeVyn" : "ForgeVyn";
  const options = url
    ? {
        body: data.body || "You have a new notification.",
        icon: ICON,
        badge: ICON,
        tag: data.tag || undefined,
        data: { url },
      }
    : {
        body: "Open ForgeVyn to manage your notifications.",
        icon: ICON,
        badge: ICON,
        tag: "forgevyn-general",
        data: { url: "/notifications" },
      };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  const path = event.notification.data && event.notification.data.url;

  if (!internalUrl(path)) return;

  event.notification.close();
  const target = new URL(path, self.location.origin).href;

  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((list) => {
        for (const client of list) {
          if (client.url.startsWith(self.location.origin)) {
            if ("navigate" in client) client.navigate(target);
            return client.focus();
          }
        }
        return self.clients.openWindow(target);
      }),
  );
});
`;

const HEADERS = {
  "Content-Type": "application/javascript; charset=utf-8",
  "Cache-Control": "no-store, no-cache, must-revalidate",
  "Service-Worker-Allowed": "/",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; worker-src 'self'; connect-src 'self'",
};

export async function GET() {
  return new Response(SW_SCRIPT, { headers: HEADERS });
}
