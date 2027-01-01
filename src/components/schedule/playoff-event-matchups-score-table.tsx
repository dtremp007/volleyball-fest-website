import { useQuery } from "@tanstack/react-query";
import * as React from "react";
import { ConfirmDialog } from "~/components/confirm-dialog";
import { ScorecardGrid } from "~/components/schedule/scorecard-grid";
import { usePermissions } from "~/hooks/use-permissions";
import { useScoreEntry, type ScoreEntryControls } from "~/hooks/use-score-entry";
import { getEnglishMatchupLabel } from "~/lib/playoffs/round-labels";
import { calculatePlayoffWinner } from "~/lib/playoffs/winner";
import { describeConflict, findReviewedConflict } from "~/lib/scorecard/conflict-review";
import {
  patchPlayoffScore,
  scoreCellKey,
  type ScorecardMatchup,
} from "~/lib/scorecard/model";
import type { ScoreEntry, ScoreSaveError } from "~/lib/scorecard/score-queue";
import { useTRPC, useTRPCClient } from "~/trpc/react";
import type { RouterOutputs } from "~/trpc/router";

type EventData = NonNullable<RouterOutputs["playoff"]["getEventMatchupsForScoring"]>;

function toScorecardMatchup(matchup: EventData["matchups"][number]): ScorecardMatchup {
  const winner = calculatePlayoffWinner(matchup);

  return {
    id: matchup.id,
    title: `${matchup.category} · ${getEnglishMatchupLabel(matchup.label)}`,
    bestOf: matchup.bestOf,
    sides: matchup.teams.map((slot) => ({
      id: slot.id,
      teamId: slot.teamId,
      name: slot.teamName ?? slot.label,
      isWinner: slot.teamId !== null && slot.teamId === winner?.winnerTeamId,
    })),
    scores: new Map(matchup.points.map((point) => [scoreCellKey(point), point.points])),
  };
}

export function PlayoffEventMatchupsScoreTable({ eventId }: { eventId: string }) {
  const trpc = useTRPC();
  const { data, isFetching } = useQuery(
    trpc.playoff.getEventMatchupsForScoring.queryOptions({ eventId }),
  );
  const { check } = usePermissions();

  if (!check("score.update") || !data) return null;
  return <PlayoffScorecard key={eventId} data={data} isFetching={isFetching} />;
}

function PlayoffScorecard({
  data,
  isFetching,
}: {
  data: EventData;
  isFetching: boolean;
}) {
  const trpc = useTRPC();
  const trpcClient = useTRPCClient();
  const { id: eventId, name, seasonId } = data.event;
  const matchups = React.useMemo(() => data.matchups.map(toScorecardMatchup), [data]);

  const scoreEntry = useScoreEntry<EventData>({
    kind: "playoff",
    seasonId,
    eventId,
    matchups,
    isFetching,
    eventQueryKey: trpc.playoff.getEventMatchupsForScoring.queryKey({ eventId }),
    saveScore: ({ matchupId, teamId, set }, points, { signal, forceOverwrite }) =>
      trpcClient.playoff.saveSetScore.mutate(
        { seasonId, matchupId, teamId, set, points, forceOverwrite },
        { signal },
      ),
    patchEvent: patchPlayoffScore,
    relatedQueryKeys: [
      trpc.playoff.pathKey(),
      trpc.matchup.getPublicUnifiedSchedule.pathKey(),
      trpc.matchup.getPublicTeamSchedule.pathKey(),
    ],
    // A decided game fills slots in later games, possibly on this same event.
    refetchEventAfterSaves: true,
  });

  const [reviewing, setReviewing] = React.useState<ScoreSaveError | null>(null);
  const conflict = findReviewedConflict(scoreEntry.entries, reviewing);

  return (
    <>
      <ScorecardGrid
        title={name}
        matchups={matchups}
        scoreEntry={scoreEntry}
        onReviewConflict={setReviewing}
      />
      {conflict && (
        <OverwriteDialog
          conflict={conflict}
          scoreEntry={scoreEntry}
          onClose={() => setReviewing(null)}
        />
      )}
    </>
  );
}

/**
 * Asks about one refused score. Only opens from "Review conflict": a refusal can arrive
 * while the next score is being typed, and a dialog would take the focus from it.
 */
function OverwriteDialog({
  conflict,
  scoreEntry,
  onClose,
}: {
  conflict: ScoreEntry;
  scoreEntry: ScoreEntryControls;
  onClose: () => void;
}) {
  const key = scoreCellKey(conflict.cell);

  return (
    <ConfirmDialog
      open
      // Also runs after confirming, when there is nothing left to discard.
      onOpenChange={(open) => {
        if (open) return;
        scoreEntry.discard(key);
        onClose();
      }}
      title="Overwrite later playoff scores?"
      description={describeConflict(conflict)}
      cancelLabel="Keep existing"
      confirmLabel="Overwrite & clear downstream scores"
      destructive
      onConfirm={() => scoreEntry.overwrite(key)}
    />
  );
}
