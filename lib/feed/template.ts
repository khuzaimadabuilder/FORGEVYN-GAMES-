import {
  STARTER_TEMPLATE_IDS,
  type StarterTemplateId,
} from "../mcp/starter-template-meta";

export function isStarterTemplateId(value: unknown): value is StarterTemplateId {
  return (
    typeof value === "string" &&
    (STARTER_TEMPLATE_IDS as readonly string[]).includes(value)
  );
}

/**
 * Starter templates inline a `highScoreKey` with the template slug. Use it to
 * tag older games that were deployed before template_slug existed.
 */
export function inferTemplateSlug(code: string): StarterTemplateId | null {
  const match = code.match(/highScoreKey\s*:\s*["']([^"']+)["']/);
  const value = match?.[1];
  return isStarterTemplateId(value) ? value : null;
}
