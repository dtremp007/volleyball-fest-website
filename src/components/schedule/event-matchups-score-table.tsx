import { useQuery } from "@tanstack/react-query";
import * as React from "react";
import { ScorecardGrid } from "~/components/schedule/scorecard-grid";
import { usePermissions } from "~/hooks/use-permissions";
import { useScoreEntry } from "~/hooks/use-score-entry";
import {
  patchRegularScore,
  scoreCellKey,
  type ScorecardMatchup,
} from "~/lib/scorecard/model";
import { useTRPC, useTRPCClient } from "~/trpc/react";
import type { RouterOutputs } from "~/trpc/router";

type EventData = NonNullable<RouterOutputs["matchup"]["getEventMatchupsForScoring"]>;

function toScorecardMatchup(matchup: EventData["matchups"][number]): ScorecardMatchup {
  const { id: matchupId, teamA, teamB } = matchup;
  const scores = new Map<string, number>();
  for (const { set, teamAScore, teamBScore } of matchup.sets) {
    if (teamAScore !== null) {
      scores.set(scoreCellKey({ matchupId, teamId: teamA.id, set }), teamAScore);
    }
    if (teamBScore !== null) {
      scores.set(scoreCellKey({ matchupId, teamId: teamB.id, set }), teamBScore);
    }
  }

  return {
    id: matchupId,
    title: matchup.category,
    bestOf: matchup.bestOf,
    sides: [teamA, teamB].map((team) => ({
      id: team.id,
      teamId: team.id,
      name: team.name,
    })),
    scores,
  };
}

export function EventMatchupsScoreTable({ eventId }: { eventId: string }) {
  const trpc = useTRPC();
  const { data, isFetching } = useQuery(
    trpc.matchup.getEventMatchupsForScoring.queryOptions({ eventId }),
  );
  const { check } = usePermissions();

  if (!check("score.update") || !data) return null;
  return <RegularScorecard key={eventId} data={data} isFetching={isFetching} />;
}

function RegularScorecard({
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
    kind: "regular",
    seasonId,
    eventId,
    matchups,
    isFetching,
    eventQueryKey: trpc.matchup.getEventMatchupsForScoring.queryKey({ eventId }),
    saveScore: ({ matchupId, teamId, set }, points, { signal }) =>
      trpcClient.matchup.saveSetScore.mutate(
        { seasonId, matchupId, teamId, set, points },
        { signal },
      ),
    patchEvent: patchRegularScore,
    relatedQueryKeys: [
      trpc.matchup.getStandings.pathKey(),
      trpc.matchup.getPublicSchedule.pathKey(),
      trpc.matchup.getPublicUnifiedSchedule.pathKey(),
      trpc.matchup.getPublicTeamSchedule.pathKey(),
      trpc.matchup.getBySeasonId.pathKey(),
      trpc.matchup.getScheduleBuilderState.pathKey(),
    ],
    refetchEventAfterSaves: false,
  });

  return <ScorecardGrid title={name} matchups={matchups} scoreEntry={scoreEntry} />;
}
