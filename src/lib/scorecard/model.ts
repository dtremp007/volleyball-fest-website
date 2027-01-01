/** One editable score: a team's points in one set of a matchup. */
export type ScoreCell = {
  matchupId: string;
  teamId: string;
  set: number;
  /** Shown when the cell has to be named outside the grid, e.g. "Tigres, set 2". */
  label: string;
};

export type ScorecardSide = {
  id: string;
  /** `null` while a playoff slot is still waiting on an earlier game. */
  teamId: string | null;
  name: string;
  isWinner?: boolean;
};

export type ScorecardMatchup = {
  id: string;
  title: string;
  bestOf: number;
  sides: ScorecardSide[];
  /** Saved points by `scoreCellKey`. */
  scores: ReadonlyMap<string, number>;
};

type CellRef = Pick<ScoreCell, "matchupId" | "teamId" | "set">;

export function scoreCellKey({ matchupId, teamId, set }: CellRef) {
  return `${matchupId}:${teamId}:${set}`;
}

export function setNumbers(bestOf: number) {
  return Array.from({ length: bestOf }, (_, index) => index + 1);
}

/** `null` means "no score", i.e. an emptied input. */
export function parseScore(text: string): number | null {
  const digits = text.replace(/\D/g, "");
  return digits === "" ? null : Number.parseInt(digits, 10);
}

/** Entry order: both teams of a set, then the next set, then the next matchup. */
export function scoreEntryOrder(
  matchups: Pick<ScorecardMatchup, "id" | "bestOf" | "sides">[],
) {
  return matchups.flatMap((matchup) =>
    setNumbers(matchup.bestOf).flatMap((set) =>
      matchup.sides.flatMap((side) =>
        side.teamId
          ? [scoreCellKey({ matchupId: matchup.id, teamId: side.teamId, set })]
          : [],
      ),
    ),
  );
}

export function adjacentCellKey(order: string[], key: string, direction: 1 | -1) {
  const index = order.indexOf(key);
  return index < 0 ? undefined : order[index + direction];
}

type RegularMatchup = {
  id: string;
  teamA: { id: string };
  teamB: { id: string };
  sets: { set: number; teamAScore: number | null; teamBScore: number | null }[];
  teamASetsWon: number;
  teamBSetsWon: number;
  hasScores: boolean;
};

/** Writes one saved score into the cached regular-season event. */
export function patchRegularScore<
  TMatchup extends RegularMatchup,
  TData extends { matchups: TMatchup[] },
>(data: TData, cell: CellRef, points: number | null): TData {
  return {
    ...data,
    matchups: data.matchups.map((matchup) => {
      if (matchup.id !== cell.matchupId) return matchup;
      const field =
        cell.teamId === matchup.teamA.id
          ? "teamAScore"
          : cell.teamId === matchup.teamB.id
            ? "teamBScore"
            : null;
      if (!field) return matchup;

      const current = matchup.sets.find((row) => row.set === cell.set) ?? {
        set: cell.set,
        teamAScore: null,
        teamBScore: null,
      };
      const sets = [
        ...matchup.sets.filter((row) => row.set !== cell.set),
        { ...current, [field]: points },
      ]
        .filter((row) => row.teamAScore !== null || row.teamBScore !== null)
        .sort((a, b) => a.set - b.set);

      let teamASetsWon = 0;
      let teamBSetsWon = 0;
      let hasScores = false;
      for (const { teamAScore, teamBScore } of sets) {
        if (teamAScore === null || teamBScore === null) continue;
        hasScores = true;
        if (teamAScore > teamBScore) teamASetsWon += 1;
        if (teamBScore > teamAScore) teamBSetsWon += 1;
      }

      return { ...matchup, sets, teamASetsWon, teamBSetsWon, hasScores };
    }),
  };
}

type PlayoffMatchup = {
  id: string;
  points: { matchupId: string; teamId: string; set: number; points: number }[];
};

/** Writes one saved score into the cached playoff event. */
export function patchPlayoffScore<
  TMatchup extends PlayoffMatchup,
  TData extends { matchups: TMatchup[] },
>(data: TData, { matchupId, teamId, set }: CellRef, points: number | null): TData {
  return {
    ...data,
    matchups: data.matchups.map((matchup) => {
      if (matchup.id !== matchupId) return matchup;
      const others = matchup.points.filter(
        (point) => point.teamId !== teamId || point.set !== set,
      );
      return {
        ...matchup,
        points:
          points === null ? others : [...others, { matchupId, teamId, set, points }],
      };
    }),
  };
}
