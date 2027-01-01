import type { ScoreEntry, ScoreSaveError } from "./score-queue";

/**
 * The refused score the operator chose to review, if it still needs an answer.
 *
 * Matched by the refusal itself rather than by cell: when the same score is refused
 * again later, that is a new refusal, and it must not open a dialog over the input
 * the operator has moved on to.
 */
export function findReviewedConflict(
  entries: ScoreEntry[],
  reviewing: ScoreSaveError | null,
) {
  if (!reviewing?.overwritable) return undefined;
  return entries.find((entry) => entry.error === reviewing);
}

export function describeConflict({ cell, points, error }: ScoreEntry) {
  const edit =
    points === null ? `Clearing ${cell.label}` : `${cell.label}: ${points} points`;
  return [
    `${edit}.`,
    error?.message,
    "Overwriting saves this score and clears the scores of those games.",
    "If you're correcting both scores of a set without changing the winner, choose Keep existing and enter the winner's new score first.",
  ]
    .filter(Boolean)
    .join(" ");
}
