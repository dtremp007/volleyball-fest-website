import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "~/lib/db/schema";
import { createTestDatabase, seedSeasonTeams } from "~/lib/db/test-database";
import { solveSchedule } from "~/lib/scheduling/solver";
import {
  autoScheduleMatchups,
  configureCategoryGroupsAndGenerateMatchups,
  generateScheduleForDates,
  regenerateMatchupsForSeason,
  SeasonHasScoresError,
} from "./schedule";
import {
  applyScheduleDraft,
  generateScheduleCandidates,
  getScheduleDrafts,
  StaleScheduleDraftError,
} from "./schedule-draft";

vi.mock("~/lib/scheduling/solver", async (importOriginal) => {
  const original = await importOriginal<typeof import("~/lib/scheduling/solver")>();
  return { ...original, solveSchedule: vi.fn(original.solveSchedule) };
});

const seasonId = "season";
const dates = ["2027-02-06", "2027-02-13"];
const teamIds = ["t1", "t2", "t3", "t4"];

let test: Awaited<ReturnType<typeof createTestDatabase>>;

beforeEach(async () => {
  test = await createTestDatabase();
  await seedSeasonTeams(test.db, { seasonId, categoryId: "mixed", teamIds });
});

afterEach(() => {
  vi.mocked(solveSchedule).mockClear();
  test.cleanup();
});

async function seedLiveSchedule() {
  await test.db
    .insert(schema.scheduleEvent)
    .values({ id: "live-event", name: "Live", startTime: "2027-01-09T16:00", seasonId });
  await test.db.insert(schema.matchup).values([
    {
      id: "m1",
      teamAId: "t1",
      teamBId: "t2",
      seasonId,
      eventId: "live-event",
      courtId: "A",
      slotIndex: 3,
    },
    { id: "m2", teamAId: "t3", teamBId: "t4", seasonId },
  ]);
}

async function liveTables() {
  return {
    events: await test.db.select().from(schema.scheduleEvent),
    matchups: await test.db.select().from(schema.matchup),
  };
}

function failSolver() {
  vi.mocked(solveSchedule).mockImplementationOnce(() => {
    throw new Error("solver failed");
  });
}

/** Fail any write that places a matchup, part-way through the commit. */
async function failPlacements() {
  await test.client.execute(`
    CREATE TRIGGER fail_placement BEFORE UPDATE ON matchup WHEN NEW.slot_index IS NOT NULL
    BEGIN SELECT RAISE(ABORT, 'placement failed'); END;
  `);
}

describe("schedule candidates", () => {
  it("leaves live events and matchups untouched", async () => {
    await seedLiveSchedule();
    const before = await liveTables();

    const drafts = await generateScheduleCandidates(test.db, {
      seasonId,
      dates,
      count: 2,
      effort: "greedy",
    });

    expect(await liveTables()).toEqual(before);
    expect(drafts.map((draft) => draft.name)).toEqual(["Candidate 1", "Candidate 2"]);
    expect(drafts[0]?.events?.map((event) => event.date.slice(0, 10))).toEqual(dates);
    expect(drafts[0]?.placements).toHaveLength(2);
  });

  it("keeps planned matchups in the draft until a candidate is applied", async () => {
    const [first, second] = await generateScheduleCandidates(test.db, {
      seasonId,
      dates,
      count: 2,
      effort: "greedy",
    });
    expect(await liveTables()).toEqual({ events: [], matchups: [] });

    await applyScheduleDraft(test.db, first!.id);
    await applyScheduleDraft(test.db, second!.id);

    const live = await liveTables();
    expect(live.events).toHaveLength(2);
    expect(live.matchups).toHaveLength(6);
    expect(live.matchups.filter((matchup) => matchup.eventId)).toHaveLength(6);
  });

  it("keeps the previous candidates and live schedule when solving fails", async () => {
    await seedLiveSchedule();
    const options = { seasonId, dates, count: 1, effort: "greedy" as const };
    await generateScheduleCandidates(test.db, options);
    const before = await liveTables();
    const draftsBefore = await getScheduleDrafts(test.db, seasonId);

    failSolver();
    await expect(generateScheduleCandidates(test.db, options)).rejects.toThrow(
      "solver failed",
    );

    expect(await liveTables()).toEqual(before);
    expect(await getScheduleDrafts(test.db, seasonId)).toEqual(draftsBefore);
  });

  it("replaces the live schedule when applied, or not at all", async () => {
    await seedLiveSchedule();
    const before = await liveTables();
    const [draft] = await generateScheduleCandidates(test.db, {
      seasonId,
      dates,
      count: 1,
      effort: "greedy",
    });

    await failPlacements();
    await expect(applyScheduleDraft(test.db, draft!.id)).rejects.toThrow();
    expect(await liveTables()).toEqual(before);

    await test.client.execute("DROP TRIGGER fail_placement");
    expect(await applyScheduleDraft(test.db, draft!.id)).toMatchObject({
      scheduledCount: 2,
      unscheduledCount: 0,
    });
    const live = await liveTables();
    expect(live.events.map((event) => event.id)).not.toContain("live-event");
    expect(live.events).toHaveLength(2);
  });

  it("rejects a candidate whose matchups have changed since", async () => {
    await seedLiveSchedule();
    const [draft] = await generateScheduleCandidates(test.db, {
      seasonId,
      dates,
      count: 1,
      effort: "greedy",
    });
    await test.db.delete(schema.matchup).where(eq(schema.matchup.id, "m2"));
    const before = await liveTables();

    await expect(applyScheduleDraft(test.db, draft!.id)).rejects.toThrow(
      StaleScheduleDraftError,
    );
    expect(await liveTables()).toEqual(before);
  });

  describe("when the candidate brings its own matchups", () => {
    beforeEach(async () => {
      await test.db.insert(schema.group).values(
        ["A", "B"].map((name) => ({
          id: name,
          name,
          seasonId,
          categoryId: "mixed",
        })),
      );
      await test.db.update(schema.seasonTeam).set({ groupId: "A" });
    });

    const seasonTeam = (teamId: string) => eq(schema.seasonTeam.teamId, teamId);

    it.each<[string, () => Promise<unknown>]>([
      [
        "a team was removed",
        () => test.db.delete(schema.seasonTeam).where(seasonTeam("t4")),
      ],
      [
        "a team was added",
        async () => {
          const [existing] = await test.db
            .select()
            .from(schema.seasonTeam)
            .where(seasonTeam("t1"));
          await test.db.insert(schema.team).values({ ...existing, id: "t5" });
          await test.db
            .insert(schema.seasonTeam)
            .values({ ...existing, teamId: "t5", groupId: null });
        },
      ],
      [
        "a team changed groups",
        () =>
          test.db.update(schema.seasonTeam).set({ groupId: "B" }).where(seasonTeam("t4")),
      ],
    ])("rejects it once %s", async (_change, changeRoster) => {
      const [draft] = await generateScheduleCandidates(test.db, {
        seasonId,
        dates,
        count: 1,
        effort: "greedy",
      });
      await changeRoster();

      await expect(applyScheduleDraft(test.db, draft!.id)).rejects.toThrow(
        StaleScheduleDraftError,
      );
      expect(await liveTables()).toEqual({ events: [], matchups: [] });
    });
  });

  it("still applies drafts saved as a plain placements array", async () => {
    await seedLiveSchedule();
    const [draft] = await generateScheduleCandidates(test.db, {
      seasonId,
      count: 1,
      effort: "greedy",
    });
    expect(draft?.events).toBeNull();
    await test.db
      .update(schema.scheduleDraft)
      .set({ placementsJson: JSON.stringify(draft!.placements) });

    await applyScheduleDraft(test.db, draft!.id);

    const live = await liveTables();
    expect(live.events.map((event) => event.id)).toEqual(["live-event"]);
    expect(live.matchups.every((matchup) => matchup.eventId === "live-event")).toBe(true);
  });
});

describe("live schedule generation", () => {
  it("leaves the schedule untouched when solving fails", async () => {
    await seedLiveSchedule();
    const before = await liveTables();

    failSolver();
    await expect(generateScheduleForDates(test.db, { seasonId, dates })).rejects.toThrow(
      "solver failed",
    );
    failSolver();
    await expect(autoScheduleMatchups(test.db, seasonId)).rejects.toThrow(
      "solver failed",
    );

    expect(await liveTables()).toEqual(before);
  });

  it("rolls back when saving fails part-way", async () => {
    await seedLiveSchedule();
    const before = await liveTables();
    await failPlacements();

    await expect(
      generateScheduleForDates(test.db, { seasonId, dates }),
    ).rejects.toThrow();

    expect(await liveTables()).toEqual(before);
  });

  it("does not commit over a score entered while solving", async () => {
    await seedLiveSchedule();
    const before = await liveTables();
    const { solveSchedule: realSolve } = await vi.importActual<
      typeof import("~/lib/scheduling/solver")
    >("~/lib/scheduling/solver");
    let scoreSaved: Promise<unknown> | undefined;
    vi.mocked(solveSchedule).mockImplementationOnce((input) => {
      scoreSaved = test.db
        .insert(schema.points)
        .values({ matchupId: "m1", teamId: "t1", seasonId, set: 1, points: 25 })
        .execute();
      return realSolve(input);
    });

    await expect(generateScheduleForDates(test.db, { seasonId, dates })).rejects.toThrow(
      SeasonHasScoresError,
    );
    await scoreSaved;
    expect(await liveTables()).toEqual(before);
  });

  it("replaces game nights and places every matchup on success", async () => {
    await seedLiveSchedule();

    const result = await generateScheduleForDates(test.db, { seasonId, dates });

    expect(result).toMatchObject({ scheduledCount: 2, unscheduledCount: 0 });
    const live = await liveTables();
    expect(live.events.map((event) => event.id).sort()).toEqual(
      [...result.eventIds].sort(),
    );
  });

  it("keeps matchups and groups when replacing them fails", async () => {
    await seedLiveSchedule();
    const before = await liveTables();
    await test.client.execute(`
      CREATE TRIGGER fail_insert BEFORE INSERT ON matchup
      BEGIN SELECT RAISE(ABORT, 'insert failed'); END;
    `);

    await expect(regenerateMatchupsForSeason(test.db, seasonId)).rejects.toThrow();
    await expect(
      configureCategoryGroupsAndGenerateMatchups(test.db, {
        seasonId,
        categoryId: "mixed",
        groups: [{ name: "A", teamIds, gamesPerTeam: 3 }],
      }),
    ).rejects.toThrow();

    expect(await liveTables()).toEqual(before);
    expect(await test.db.select().from(schema.group)).toEqual([]);
  });

  it("configures groups and matchups together", async () => {
    await configureCategoryGroupsAndGenerateMatchups(test.db, {
      seasonId,
      categoryId: "mixed",
      groups: [{ name: "A", teamIds, gamesPerTeam: 3 }],
    });

    const [group] = await test.db.select().from(schema.group);
    const teams = await test.db.select().from(schema.seasonTeam);
    expect(teams.every((team) => team.groupId === group?.id)).toBe(true);
    expect((await liveTables()).matchups).toHaveLength(6);
  });
});
