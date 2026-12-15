"use client";

import { useEffect, useState } from "react";
import { WifiOff } from "lucide-react";

/** Slim banner shown while the browser is offline. */
export function OfflineBanner() {
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    update();

    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  if (!offline) return null;

  return (
    <div className="animate-slide-up sticky top-0 z-[70] flex items-center justify-center gap-2 border-b border-amber-400/20 bg-amber-400/10 px-4 py-2 text-xs font-medium text-amber-200">
      <WifiOff className="h-3.5 w-3.5" />
      You&apos;re offline. Some things may not update until you reconnect.
    </div>
  );
}
