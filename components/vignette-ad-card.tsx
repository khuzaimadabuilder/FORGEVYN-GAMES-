"use client";

import { useEffect, useRef, useState } from "react";
import { Loader, Sparkles } from "lucide-react";
import { supabase } from "@/lib/supabase/client";
import {
  MONETAG_VIGNETTE_ORIGIN,
  MONETAG_VIGNETTE_SCRIPT_URL,
  MONETAG_VIGNETTE_ZONE_ID,
} from "@/lib/ads/config";

/**
 * 9:16 Vignette ad card shown in the feed after every 6 games.
 *
 * - Loads Monetag's vignette script on demand with zone 12619445.
 * - Never touches service workers or Notification.requestPermission.
 * - Never runs inside a game iframe.
 * - Only requests an *unverified* impression record. Verified 1-point
 *   attributions come exclusively from Monetag S2S postbacks on the server.
 */
export function VignetteAdCard({ groupGameIds }: { groupGameIds: string[] }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const scriptRef = useRef<HTMLScriptElement | null>(null);
  const [zoneId, setZoneId] = useState(MONETAG_VIGNETTE_ZONE_ID);
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "unavailable">("loading");

  useEffect(() => {
    let cancelled = false;

    async function init() {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;

      try {
        const response = await fetch("/api/ads/vignette", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({ mode: "init", groupGameIds }),
        });
        const result = (await response.json().catch(() => null)) as
          | { ok?: boolean; sessionToken?: string; zoneId?: string }
          | null;

        if (cancelled) return;
        if (!response.ok || !result?.ok || !result.sessionToken) {
          setStatus("unavailable");
          return;
        }
        setZoneId(result.zoneId ?? MONETAG_VIGNETTE_ZONE_ID);
        setSessionToken(result.sessionToken);
        setStatus("ready");
      } catch {
        if (!cancelled) setStatus("unavailable");
      }
    }

    const timer = window.setTimeout(() => {
      void init();
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [groupGameIds.join("|")]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!sessionToken || !containerRef.current) return;

    const script = document.createElement("script");
    script.src = MONETAG_VIGNETTE_SCRIPT_URL;
    script.async = true;
    script.dataset.zone = zoneId;
    script.dataset.session = sessionToken;
    scriptRef.current = script;

    script.onload = () => {
      // Unverified impression only. Verified points require S2S postback.
      void (async () => {
        const { data } = await supabase.auth.getSession();
        const token = data.session?.access_token;
        if (!token) return;
        await fetch("/api/ads/vignette", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            mode: "impression",
            groupGameIds,
            sessionToken,
          }),
        }).catch(() => {});
      })();
    };

    containerRef.current.appendChild(script);

    const onMessage = (event: MessageEvent) => {
      // Ad-domain signals are observed but NEVER used to mint verified points.
      if (event.origin !== MONETAG_VIGNETTE_ORIGIN) return;
    };
    window.addEventListener("message", onMessage);

    return () => {
      window.removeEventListener("message", onMessage);
      script.remove();
      scriptRef.current = null;
    };
  }, [sessionToken, zoneId, groupGameIds.join("|")]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden rounded-2xl border border-white/[0.08] bg-[#0b1220]">
      <div className="flex items-center justify-between px-4 pt-4">
        <span className="rounded-full border border-white/15 bg-white/5 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-widest text-slate-300">
          Ad
        </span>
        <Sparkles className="h-4 w-4 text-accent" />
      </div>

      <div ref={containerRef} className="relative flex-1" aria-label="Sponsored ad" />

      <div className="flex items-center gap-2 border-t border-white/[0.06] px-4 py-3 text-[11px] text-slate-400">
        {status === "loading" ? (
          <>
            <Loader className="h-3.5 w-3.5 animate-spin text-accent" />
            Loading ad…
          </>
        ) : status === "unavailable" ? (
          "Ads are unavailable right now. Keep scrolling to play more games."
        ) : (
          "Ad · Supports ForgeVyn creators"
        )}
      </div>
    </div>
  );
}
