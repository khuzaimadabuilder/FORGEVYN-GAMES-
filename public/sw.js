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

  // Only ForgeVyn push payloads carry a relative target URL.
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

