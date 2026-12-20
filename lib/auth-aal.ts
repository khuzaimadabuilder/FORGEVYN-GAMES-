/**
 * Assurance-level helpers for server routes.
 *
 * Supabase access tokens carry an `aal` claim ("aal1" or "aal2"). Moderators
 * with a verified authenticator must present an aal2 session before privileged
 * actions; tokens without the claim are treated as legacy and allowed.
 */

export function jwtAssuranceLevel(token: string): string | null {
  try {
    const payload = token.split(".")[1];
    if (!payload) return null;

    const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
    const json = JSON.parse(atob(padded)) as { aal?: unknown };

    return typeof json.aal === "string" ? json.aal : null;
  } catch {
    return null;
  }
}

/** True when the token explicitly says aal1 (a step-up code is required). */
export function needsAssuranceStepUp(token: string): boolean {
  const aal = jwtAssuranceLevel(token);
  return aal !== null && aal !== "aal2";
}
