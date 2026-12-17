/**
 * Backwards-compatible type surface.
 *
 * The ranking logic now lives in `lib/feed/fyp.ts` (strict unseen-first FYP
 * engine). This file only re-exports the shared types so older imports keep
 * compiling; do not add new ranking logic here.
 */

export type {
  FeedCandidate,
  FypCandidate,
  FypDebug,
  FypDecision,
  FypPool,
  FypReason,
  FypSelectorOptions,
  FypScoreParts,
  FypState,
  FypViewer,
  HighPlayEntry,
  InteractionKind,
  RankedGame,
  ViewerInteraction,
  ViewerSignals,
} from "./fyp";

export { FypSelector, formatFypDebug, isEligible, logFypDecision, rankAll } from "./fyp";
