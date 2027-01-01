/* ForgeVyn service worker: web push + notification clicks. No third-party imports. */
/* Mirror of app/sw.js/route.ts — keep both copies identical. */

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

  // Only ForgeVyn-tagged payloads with a safe internal path get their own
  // message. Unknown/third-party pushes collapse into one neutral notice so
  // Chrome does not warn about invisible push events.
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
  const path =
    event.notification.data && event.notification.data.url;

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
