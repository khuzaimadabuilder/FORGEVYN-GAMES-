"use client";

import { useEffect } from "react";

/**
 * Keeps the active service worker on the clean ForgeVyn /sw.js and forces an
 * update check on every page load. Rogue workers (for example a cached worker
 * that imported a third-party ad script) are unregistered.
 */
export function SwGuard() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;

    void navigator.serviceWorker.getRegistrations().then((registrations) => {
      for (const registration of registrations) {
        const scriptUrl =
          registration.active?.scriptURL ??
          registration.waiting?.scriptURL ??
          registration.installing?.scriptURL ??
          "";

        if (scriptUrl && !scriptUrl.endsWith("/sw.js")) {
          void registration.unregister();
        } else {
          void registration.update();
        }
      }
    });

    void navigator.serviceWorker
      .register("/sw.js", { updateViaCache: "none" })
      .catch(() => {});
  }, []);

  return null;
}
