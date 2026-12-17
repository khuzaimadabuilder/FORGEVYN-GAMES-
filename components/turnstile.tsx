"use client";

import { useEffect, useRef } from "react";

// The site key is public and safe to ship in the browser.
export const TURNSTILE_SITE_KEY =
  process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "0x4AAAAAAGz9oKNS0iVVPi-j";

type TurnstileApi = {
  render: (element: HTMLElement, options: Record<string, unknown>) => string;
  remove: (widgetId: string) => void;
};

function turnstileApi(): TurnstileApi | undefined {
  return (window as unknown as { turnstile?: TurnstileApi }).turnstile;
}

export function Turnstile({
  onToken,
}: {
  onToken: (token: string | null) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetRef = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    function render() {
      if (cancelled || !containerRef.current || widgetRef.current) return;
      const api = turnstileApi();
      if (!api) return;

      widgetRef.current = api.render(containerRef.current, {
        sitekey: TURNSTILE_SITE_KEY,
        theme: "dark",
        size: "flexible",
        callback: (token: string) => onToken(token),
        "expired-callback": () => onToken(null),
        "error-callback": () => onToken(null),
      });
    }

    const existing = document.querySelector(
      "script[data-forgevyn-turnstile]",
    );

    if (existing) {
      if (turnstileApi()) render();
      else existing.addEventListener("load", render, { once: true });
    } else {
      const script = document.createElement("script");
      script.src =
        "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      script.defer = true;
      script.dataset.forgevynTurnstile = "1";
      script.addEventListener("load", render, { once: true });
      document.head.appendChild(script);
    }

    return () => {
      cancelled = true;
      const api = turnstileApi();
      if (api && widgetRef.current) {
        try {
          api.remove(widgetRef.current);
        } catch {
          // Widget already gone.
        }
      }
      widgetRef.current = null;
    };
  }, [onToken]);

  return <div ref={containerRef} className="min-h-[65px]" />;
}
