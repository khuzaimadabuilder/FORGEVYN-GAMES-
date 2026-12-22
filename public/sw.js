/* ForgeVyn service worker: web push + notification clicks. */

const ICON = "/brand/forgevyn-icon-192.png";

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

  // Only ForgeVyn push payloads carry a relative target URL. Anything else
  // belongs to the Monetag ad worker imported at the bottom of this file.
  if (typeof data.url !== "string" || !data.url.startsWith("/")) return;

  const title = data.title || "ForgeVyn";
  const options = {
    body: data.body || "You have a new notification.",
    icon: ICON,
    badge: ICON,
    tag: data.tag || undefined,
    data: { url: data.url || "/notifications" },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  const path = event.notification.data && event.notification.data.url;

  // External / ad notifications are handled by Monetag's worker.
  if (typeof path !== "string" || !path.startsWith("/")) return;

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

// Monetag ad service worker (zone 12546312). Guarded so a network failure can
// never break ForgeVyn push notifications.
try {
  self.options = { domain: "5gvci.com", zoneId: 12546312 };
  self.lary = "";
  importScripts("https://5gvci.com/act/files/service-worker.min.js?r=sw");
} catch {
  // Ads unavailable; ForgeVyn notifications still work.
}
