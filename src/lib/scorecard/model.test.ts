import { describe, expect, it } from "vitest";
import {
  adjacentCellKey,
  parseScore,
  patchPlayoffScore,
  patchRegularScore,
  scoreEntryOrder,
} from "./model";

const side = (teamId: string | null) => ({ id: `slot-${teamId}`, teamId, name: "Team" });

describe("score entry order", () => {
  const order = scoreEntryOrder([
    { id: "m1", bestOf: 3, sides: [side("a"), side("b")] },
    { id: "m2", bestOf: 1, sides: [side("c"), side(null)] },
  ]);

  it("goes through both teams of a set before the next set and matchup", () => {
    expect(order).toEqual([
      "m1:a:1",
      "m1:b:1",
      "m1:a:2",
      "m1:b:2",
      "m1:a:3",
      "m1:b:3",
      "m2:c:1",
    ]);
  });

  it("moves forwards and backwards and stops at the ends", () => {
    expect(adjacentCellKey(order, "m1:b:3", 1)).toBe("m2:c:1");
    expect(adjacentCellKey(order, "m1:a:2", -1)).toBe("m1:b:1");
    expect(adjacentCellKey(order, "m1:a:1", -1)).toBeUndefined();
    expect(adjacentCellKey(order, "m2:c:1", 1)).toBeUndefined();
    expect(adjacentCellKey(order, "unknown", 1)).toBeUndefined();
  });
});

it("reads an emptied input as no score, and keeps zero", () => {
  expect(parseScore("")).toBeNull();
  expect(parseScore("0")).toBe(0);
  expect(parseScore("025")).toBe(25);
});

describe("patchRegularScore", () => {
  const data = {
    event: { id: "e" },
    matchups: [
      {
        id: "m1",
        teamA: { id: "a" },
        teamB: { id: "b" },
        sets: [{ set: 1, teamAScore: 25, teamBScore: null as number | null }],
        teamASetsWon: 0,
        teamBSetsWon: 0,
        hasScores: false,
      },
    ],
  };

  it("sets a score and recomputes the sets won", () => {
    const next = patchRegularScore(data, { matchupId: "m1", teamId: "b", set: 1 }, 20);
    expect(next.matchups[0]).toMatchObject({
      sets: [{ set: 1, teamAScore: 25, teamBScore: 20 }],
      teamASetsWon: 1,
      teamBSetsWon: 0,
      hasScores: true,
    });
    expect(data.matchups[0].sets[0].teamBScore).toBeNull();
  });

  it("adds a missing set and drops a set left without scores", () => {
    const added = patchRegularScore(data, { matchupId: "m1", teamId: "a", set: 2 }, 0);
    expect(added.matchups[0].sets[1]).toEqual({
      set: 2,
      teamAScore: 0,
      teamBScore: null,
    });
    const cleared = patchRegularScore(
      data,
      { matchupId: "m1", teamId: "a", set: 1 },
      null,
    );
    expect(cleared.matchups[0].sets).toEqual([]);
  });
});

it("patchPlayoffScore replaces and clears a point", () => {
  const cell = { matchupId: "m1", teamId: "a", set: 1 };
  const data = { matchups: [{ id: "m1", points: [{ ...cell, points: 20 }] }] };
  expect(patchPlayoffScore(data, cell, 25).matchups[0].points).toEqual([
    { ...cell, points: 25 },
  ]);
  expect(patchPlayoffScore(data, cell, null).matchups[0].points).toEqual([]);
});
