import { Check, CloudUpload, LoaderCircle, RotateCw, TriangleAlert } from "lucide-react";
import * as React from "react";
import { Button } from "~/components/ui/button";
import type { ScoreEntryControls } from "~/hooks/use-score-entry";
import {
  scoreCellKey,
  setNumbers,
  type ScoreCell,
  type ScorecardMatchup,
} from "~/lib/scorecard/model";
import type { ScoreEntry, ScoreSaveError } from "~/lib/scorecard/score-queue";
import { cn } from "~/lib/utils";

const STATUS_TEXT: Record<ScoreEntry["status"], string> = {
  pending: "Waiting to save",
  saving: "Saving",
  saved: "Saved",
  failed: "Not saved",
};

type ScorecardGridProps = {
  title: string;
  matchups: ScorecardMatchup[];
  scoreEntry: ScoreEntryControls;
  /** Lets the operator decide about a score refused as `overwritable`. */
  onReviewConflict?: (error: ScoreSaveError) => void;
};

/**
 * Inputs sit in the DOM set by set, so Enter, Tab and the phone keyboard's
 * next/previous arrows all follow the same order.
 */
export function ScorecardGrid({
  title,
  matchups,
  scoreEntry,
  onReviewConflict,
}: ScorecardGridProps) {
  const gridRef = React.useRef<HTMLDivElement>(null);
  const maxSets = Math.max(1, ...matchups.map((matchup) => matchup.bestOf));

  const focusCell = (key: string) => {
    const input = gridRef.current?.querySelector<HTMLInputElement>(
      `input[data-score-cell="${CSS.escape(key)}"]`,
    );
    input?.focus();
    return Boolean(input);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>, key: string) => {
    if (event.key === "Escape") {
      scoreEntry.revert(key);
      return;
    }
    if (event.key !== "Enter") return;
    event.preventDefault();
    scoreEntry.commit(key);
    const nextKey = scoreEntry.adjacentKey(key, event.shiftKey ? -1 : 1);
    if (nextKey) focusCell(nextKey);
  };

  return (
    <div className="mx-auto my-8 max-w-4xl">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-lg font-semibold">{title}</h3>
        <SaveSummary entries={scoreEntry.entries} />
      </div>

      {matchups.length === 0 && (
        <p className="text-muted-foreground">No matchups on this event yet.</p>
      )}

      <div ref={gridRef} className="divide-y border-y">
        {matchups.map((matchup) => (
          <div
            key={matchup.id}
            role="group"
            aria-label={matchup.sides.map((side) => side.name).join(" vs ")}
            className="overflow-x-auto py-4"
          >
            <div
              className="grid grid-flow-col grid-rows-[auto_2.75rem_2.75rem] items-center gap-x-2 gap-y-1.5 p-1"
              style={{
                gridTemplateColumns: `minmax(6rem, 1fr) repeat(${maxSets}, minmax(3rem, 5rem))`,
              }}
            >
              <span className="text-muted-foreground line-clamp-2 text-xs">
                {matchup.title}
              </span>
              {matchup.sides.map((side) => (
                <span
                  key={side.id}
                  className={cn(
                    "line-clamp-2 text-sm leading-tight",
                    side.isWinner && "font-semibold",
                    !side.teamId && "text-muted-foreground",
                  )}
                >
                  {side.name}
                  {side.isWinner && <span className="sr-only"> (winner)</span>}
                </span>
              ))}

              {setNumbers(matchup.bestOf).map((set) => (
                <React.Fragment key={set}>
                  <span
                    className="text-muted-foreground text-center text-xs"
                    aria-hidden="true"
                  >
                    Set {set}
                  </span>
                  {matchup.sides.map((side) => {
                    if (!side.teamId) {
                      return (
                        <div key={side.id} className="bg-muted/50 h-11 rounded-md" />
                      );
                    }

                    const cell: ScoreCell = {
                      matchupId: matchup.id,
                      teamId: side.teamId,
                      set,
                      label: `${side.name}, set ${set}`,
                    };
                    const key = scoreCellKey(cell);
                    const savedPoints = matchup.scores.get(key) ?? null;
                    const { text, status, error } = scoreEntry.getCell(cell, savedPoints);

                    return (
                      <ScoreInput
                        key={side.id}
                        cellKey={key}
                        label={cell.label}
                        text={text}
                        status={status}
                        errorMessage={error?.message}
                        onType={(value) => scoreEntry.type(cell, value, savedPoints)}
                        onCommit={() => scoreEntry.commit(key)}
                        onKeyDown={(event) => handleKeyDown(event, key)}
                        onRetry={() => scoreEntry.retry(key)}
                        onReviewConflict={
                          error?.overwritable && onReviewConflict
                            ? () => onReviewConflict(error)
                            : undefined
                        }
                      />
                    );
                  })}
                </React.Fragment>
              ))}
            </div>
          </div>
        ))}
      </div>

      <UnsavedBanner scoreEntry={scoreEntry} onReviewConflict={onReviewConflict} />
    </div>
  );
}

function ScoreInput({
  cellKey,
  label,
  text,
  status,
  errorMessage,
  onType,
  onCommit,
  onKeyDown,
  onRetry,
  onReviewConflict,
}: {
  cellKey: string;
  label: string;
  text: string;
  status: ScoreEntry["status"] | undefined;
  errorMessage: string | undefined;
  onType: (text: string) => void;
  onCommit: () => void;
  onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  onRetry: () => void;
  onReviewConflict: (() => void) | undefined;
}) {
  const statusId = React.useId();
  const isFailed = status === "failed";

  return (
    <div className="relative">
      <input
        type="text"
        inputMode="numeric"
        pattern="[0-9]*"
        maxLength={3}
        autoComplete="off"
        enterKeyHint="next"
        data-score-cell={cellKey}
        aria-label={label}
        aria-invalid={isFailed || undefined}
        aria-describedby={status ? statusId : undefined}
        className={cn(
          "border-input focus:border-ring focus:ring-ring/50 h-11 w-full scroll-mb-32 rounded-md border bg-transparent px-1 text-center text-base tabular-nums outline-none focus:ring-[3px]",
          isFailed && "border-destructive bg-destructive/5 border-dashed pr-7",
        )}
        value={text}
        onChange={(event) => onType(event.target.value.replace(/\D/g, ""))}
        onFocus={(event) => event.currentTarget.select()}
        onBlur={onCommit}
        onKeyDown={onKeyDown}
      />
      {status && (
        <span id={statusId} className="sr-only">
          {STATUS_TEXT[status]}
          {errorMessage && `. ${errorMessage}`}
        </span>
      )}
      {isFailed ? (
        // Skipped by Tab to keep score entry flowing. The banner has the same action.
        <button
          type="button"
          tabIndex={-1}
          aria-label={onReviewConflict ? `Review conflict: ${label}` : `Retry ${label}`}
          title={onReviewConflict ? `Review conflict. ${errorMessage}` : errorMessage}
          className="text-destructive absolute inset-y-0 right-0 flex w-7 items-center justify-center"
          onClick={onReviewConflict ?? onRetry}
        >
          {onReviewConflict ? (
            <TriangleAlert className="size-4" aria-hidden="true" />
          ) : (
            <RotateCw className="size-4" aria-hidden="true" />
          )}
        </button>
      ) : (
        status && <StatusIcon status={status} />
      )}
    </div>
  );
}

function StatusIcon({ status }: { status: "pending" | "saving" | "saved" }) {
  const Icon = { pending: CloudUpload, saving: LoaderCircle, saved: Check }[status];
  return (
    <Icon
      aria-hidden="true"
      className={cn(
        "text-muted-foreground pointer-events-none absolute top-1 right-1 size-3",
        status === "saving" && "motion-safe:animate-spin",
        status === "saved" && "text-emerald-600 dark:text-emerald-400",
      )}
    />
  );
}

function SaveSummary({ entries }: { entries: ScoreEntry[] }) {
  const saving = entries.filter(
    (entry) => entry.status === "pending" || entry.status === "saving",
  ).length;
  const failed = entries.filter((entry) => entry.status === "failed").length;

  let text = "";
  if (failed > 0) text = `${failed} not saved`;
  else if (saving > 0) text = `Saving ${saving}…`;
  else if (entries.length > 0) text = "All scores saved";

  return (
    <p role="status" className="text-muted-foreground min-h-5 text-sm">
      {text}
    </p>
  );
}

/** Stuck to the bottom of the screen so that it never shifts the inputs above it. */
function UnsavedBanner({
  scoreEntry,
  onReviewConflict,
}: Pick<ScorecardGridProps, "scoreEntry" | "onReviewConflict">) {
  const failed = scoreEntry.entries.filter((entry) => entry.status === "failed");
  if (failed.length === 0) return null;

  const needsDecision = failed.filter((entry) => !entry.error?.retryable).length;
  const canRetryAll = needsDecision < failed.length;
  const firstConflict = failed.find((entry) => entry.error?.overwritable)?.error;

  return (
    <section
      aria-label="Unsaved scores"
      className="border-destructive bg-background sticky bottom-2 z-10 mt-4 rounded-md border p-2 shadow-md"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex min-h-11 items-center gap-2 pl-1 text-sm font-medium">
          <TriangleAlert
            className="text-destructive size-4 shrink-0"
            aria-hidden="true"
          />
          {failed.length === 1
            ? "1 score not saved"
            : `${failed.length} scores not saved`}
        </p>
        <div className="flex flex-wrap gap-2">
          {canRetryAll && (
            <Button
              variant={firstConflict && onReviewConflict ? "outline" : "default"}
              className="h-11"
              onClick={scoreEntry.retryAll}
            >
              <RotateCw aria-hidden="true" />
              Retry all unsaved
            </Button>
          )}
          {firstConflict && onReviewConflict && (
            <Button className="h-11" onClick={() => onReviewConflict(firstConflict)}>
              Review conflict
            </Button>
          )}
        </div>
      </div>
      {/* Collapsed, so the inputs stay reachable on a phone during an outage. */}
      <details className="text-sm">
        <summary className="text-muted-foreground cursor-pointer px-1 py-2">
          {needsDecision > 0
            ? `Review scores (${needsDecision} need you)`
            : "Show scores"}
        </summary>
        {canRetryAll && (
          <p className="text-muted-foreground px-1 pb-1">
            Connection problems are retried automatically.
          </p>
        )}
        <ul className="max-h-48 divide-y overflow-y-auto px-1">
          {failed.map(({ cell, points, error }) => {
            const key = scoreCellKey(cell);
            return (
              <li key={key} className="py-2">
                <p>
                  <span className="font-medium">{cell.label}:</span>{" "}
                  <span className="tabular-nums">{points ?? "cleared"}</span>
                </p>
                <p className="text-muted-foreground">{error?.message}</p>
                <div className="mt-1 flex gap-2">
                  {error?.overwritable && onReviewConflict ? (
                    <Button
                      variant="outline"
                      className="h-11"
                      aria-label={`Review conflict: ${cell.label}`}
                      onClick={() => onReviewConflict(error)}
                    >
                      Review conflict
                    </Button>
                  ) : (
                    <Button
                      variant="outline"
                      className="h-11"
                      aria-label={`Save ${cell.label} again`}
                      onClick={() => scoreEntry.retry(key)}
                    >
                      {error?.retryable ? "Retry" : "Save mine"}
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    className="h-11"
                    aria-label={`Discard ${cell.label}`}
                    onClick={() => scoreEntry.discard(key)}
                  >
                    Discard
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      </details>
    </section>
  );
}
