/**
 * Public Monetag Vignette configuration for the ForgeVyn feed.
 *
 * Zone ID is public (not a secret) and follows the repo's env-with-fallback
 * pattern used by the Turnstile site key. NEVER load this script or zone inside
 * public/sw.js or app/sw.js/route.ts — Vignette is a banner/overlay format and
 * must never re-enable push notifications.
 */

export const MONETAG_VIGNETTE_ZONE_ID =
  process.env.NEXT_PUBLIC_MONETAG_VIGNETTE_ZONE_ID?.trim() || "12619445";

export const MONETAG_VIGNETTE_SCRIPT_URL = "https://n6wxm.com/vignette.min.js";
export const MONETAG_VIGNETTE_ORIGIN = "https://n6wxm.com";

/** Six games per feed ad card (1 verified point across up to 6 games). */
export const VIGNETTE_GAMES_PER_AD = 6;
