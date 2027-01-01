import { describe, expect, it } from "vitest";
import { createScheduleStore, hasUnsavedChanges, UNDO_LIMIT } from "./store";
import type { Matchup, ScheduleEvent } from "./types";

function matchup(id: string, hasScores = false): Matchup {
  const team = (side: string) => ({
    id: `${id}-${side}`,
    name: `${id} ${side}`,
    logoUrl: "",
    category: "A",
  });
  return { id, category: "A", hasScores, teamA: team("home"), teamB: team("away") };
}

function night(id: string, courtA: Matchup[] = []): ScheduleEvent {
  return {
    id,
    name: id,
    date: "2026-01-01 16:00",
    startTime: "16:00",
    courts: [
      { id: "A", matchups: courtA },
      { id: "B", matchups: [] },
    ],
  };
}

function setup() {
  const store = createScheduleStore({
    events: [night("night", [matchup("m1"), matchup("m2")])],
    unscheduledMatchups: [matchup("m3")],
    matchupsByCategory: {},
  });
  const board = () => {
    const { events, unscheduledMatchups } = store.getState();
    return {
      a: events[0]?.courts[0].matchups.map((m) => m.id),
      b: events[0]?.courts[1].matchups.map((m) => m.id),
      unscheduled: unscheduledMatchups.map((m) => m.id),
    };
  };
  return { store, board, actions: () => store.getState() };
}

const fromCourtA = (index: number) => ({
  type: "scheduled" as const,
  eventId: "night",
  courtId: "A" as const,
  index,
});

describe("undo", () => {
  it("reverts moves, assignments and reorders one at a time", () => {
    const { board, actions } = setup();
    const start = board();

    actions().moveMatchupToCourt(matchup("m3"), { type: "unscheduled" }, "night", "B");
    const assigned = board();
    actions().moveMatchupToCourt(matchup("m1"), fromCourtA(0), "night", "B", 0);
    const moved = board();
    expect(moved).toEqual({ a: ["m2"], b: ["m1", "m3"], unscheduled: [] });
    actions().reorderMatchup("night", "B", "m1", "m3");
    const reordered = board();
    actions().moveScheduledToUnscheduled(matchup("m2"), "night", "A", 0);

    actions().undo();
    expect(board()).toEqual(reordered);
    actions().undo();
    expect(board()).toEqual(moved);
    actions().undo();
    expect(board()).toEqual(assigned);
    actions().undo();
    expect(board()).toEqual(start);
    actions().undo();
    expect(board()).toEqual(start);
  });

  it("brings back a deleted event with its games", () => {
    const { board, actions } = setup();
    const start = board();
    actions().deleteEvent("night");
    expect(board().unscheduled).toEqual(["m3", "m1", "m2"]);
    actions().undo();
    expect(board()).toEqual(start);
  });

  it("counts as a new edit, so the reverted board is saved too", () => {
    const { store, actions } = setup();
    actions().deleteEvent("night");
    actions().saveSucceeded(store.getState().editVersion);
    expect(hasUnsavedChanges(store.getState())).toBe(false);
    actions().undo();
    expect(store.getState().editVersion).toBe(2);
    expect(hasUnsavedChanges(store.getState())).toBe(true);
  });

  it("treats typing in one field as a single step", () => {
    const { store, actions } = setup();
    for (const name of ["F", "Fi", "Final"]) actions().updateEvent("night", { name });
    expect(store.getState().undoStack).toHaveLength(1);
    actions().undo();
    expect(store.getState().events[0]?.name).toBe("night");
  });

  it("waits for an active drag to finish", () => {
    const { board, actions } = setup();
    actions().moveScheduledToUnscheduled(matchup("m1"), "night", "A", 0);
    const before = board();
    actions().setActiveMatchup(matchup("m2"));
    actions().undo();
    expect(board()).toEqual(before);
  });

  it("keeps a bounded history", () => {
    const { store, actions } = setup();
    for (let i = 0; i < UNDO_LIMIT + 5; i++) {
      actions().addEvent(`Night ${i}`, "2026-02-01 16:00");
    }
    expect(store.getState().undoStack).toHaveLength(UNDO_LIMIT);
  });
});

describe("edit tracking", () => {
  it("ignores actions that change nothing or are refused", () => {
    const locked = matchup("played", true);
    const store = createScheduleStore({
      events: [night("night", [locked])],
      unscheduledMatchups: [matchup("m1")],
      matchupsByCategory: {},
    });
    const actions = store.getState();

    actions.updateEvent("night", { name: "night" });
    actions.moveMatchupToCourt(locked, fromCourtA(0), "night", "A");
    expect(actions.moveScheduledToUnscheduled(locked, "night", "A", 0)).toBe(false);
    expect(
      actions.moveMatchupToCourt(matchup("m1"), { type: "unscheduled" }, "night", "A", 0),
    ).toBe(false);
    expect(store.getState()).toMatchObject({ editVersion: 0, undoStack: [] });
  });

  it("does not schedule a game twice when its drag source is out of date", () => {
    const { board, actions } = setup();
    const before = board();
    actions().moveMatchupToCourt(matchup("m1"), { type: "unscheduled" }, "night", "B");
    expect(board()).toEqual(before);
  });

  it("never moves savedVersion backwards", () => {
    const { store, actions } = setup();
    actions().deleteEvent("night");
    actions().undo();
    actions().saveSucceeded(2);
    actions().saveSucceeded(1);
    expect(store.getState().savedVersion).toBe(2);
  });
});

describe("store isolation", () => {
  it("keeps edits, versions and undo history per builder", () => {
    const regular = setup();
    const playoffs = setup();
    const before = playoffs.store.getState();
    regular.actions().deleteEvent("night");
    expect(playoffs.store.getState()).toBe(before);
    expect(hasUnsavedChanges(playoffs.store.getState())).toBe(false);
    expect(hasUnsavedChanges(regular.store.getState())).toBe(true);
  });
});
