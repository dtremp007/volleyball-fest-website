import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ScorecardGrid } from "~/components/schedule/scorecard-grid";
import type { ScoreEntryControls } from "~/hooks/use-score-entry";
import { describeConflict, findReviewedConflict } from "./conflict-review";
import type { ScorecardMatchup } from "./model";
import { ScoreQueue, type ScoreEntry } from "./score-queue";

const cell = { matchupId: "m1", teamId: "a", set: 1, label: "Aces, set 1" };
const KEY = "m1:a:1";

/** A queue whose server refuses every score, as a fresh error each time. */
async function refuse(overwritable = true) {
  const queue = new ScoreQueue({
    storagePrefix: "test:",
    save: () => Promise.reject(new Error("refused")),
    describeError: () => ({
      message: "Later games have scores: Final.",
      retryable: false,
      overwritable,
    }),
  });
  queue.setDraft(cell, "25", null);
  queue.commit(KEY);
  await vi.waitFor(() => expect(entriesOf(queue)[0]?.status).toBe("failed"));
  return queue;
}

const entriesOf = (queue: ScoreQueue) => [...queue.getSnapshot().entries.values()];

describe("findReviewedConflict", () => {
  it("opens nothing until the operator asks", async () => {
    const entries = entriesOf(await refuse());
    expect(findReviewedConflict(entries, null)).toBeUndefined();
    expect(findReviewedConflict(entries, entries[0].error!)).toBe(entries[0]);
  });

  it("does not reopen by itself when an overwrite is refused again", async () => {
    const queue = await refuse();
    const reviewing = entriesOf(queue)[0].error!;

    queue.overwrite(KEY);
    expect(findReviewedConflict(entriesOf(queue), reviewing)).toBeUndefined();
    await vi.waitFor(() => expect(entriesOf(queue)[0]?.status).toBe("failed"));

    expect(entriesOf(queue)[0].error?.overwritable).toBe(true);
    expect(findReviewedConflict(entriesOf(queue), reviewing)).toBeUndefined();
  });

  it("ignores refusals that can't be overwritten", async () => {
    const entries = entriesOf(await refuse(false));
    expect(findReviewedConflict(entries, entries[0].error!)).toBeUndefined();
  });
});

it("explains the overwrite and how to correct both scores of a set", () => {
  const entry: ScoreEntry = {
    cell,
    points: 25,
    baseline: null,
    status: "failed",
    error: { message: "Later games have scores: Final.", retryable: false },
  };
  const text = describeConflict(entry);
  expect(text).toMatch(/^Aces, set 1: 25 points\. Later games have scores: Final\. /);
  expect(text).toContain(
    "If you're correcting both scores of a set without changing the winner, choose Keep existing and enter the winner's new score first.",
  );
  expect(describeConflict({ ...entry, points: null })).toMatch(/^Clearing Aces, set 1\./);
});

describe("ScorecardGrid", () => {
  const matchup: ScorecardMatchup = {
    id: "m1",
    title: "Mixed · Semifinal 1",
    bestOf: 1,
    sides: [{ id: "s1", teamId: "a", name: "Aces", isWinner: false }],
    scores: new Map(),
  };

  function render(entries: ScoreEntry[]) {
    const scoreEntry = {
      entries,
      getCell: () => ({
        text: "25",
        status: entries[0].status,
        error: entries[0].error,
      }),
    } as unknown as ScoreEntryControls;
    return renderToStaticMarkup(
      createElement(ScorecardGrid, {
        title: "Playoffs",
        matchups: [matchup],
        scoreEntry,
        onReviewConflict: () => {},
      }),
    );
  }

  it("offers to review a conflict on the cell, the banner and the list", async () => {
    const html = render(entriesOf(await refuse()));
    expect(html.match(/aria-label="Review conflict: Aces, set 1"/g)).toHaveLength(2);
    expect(html.match(/>Review conflict</g)).toHaveLength(2);
    expect(html).not.toContain("Retry");
    expect(html).not.toContain("Save mine");
  });

  it("keeps plain retries for other failures", async () => {
    const html = render(entriesOf(await refuse(false)));
    expect(html).not.toContain("Review conflict");
    expect(html).toContain("Save mine");
  });
});
