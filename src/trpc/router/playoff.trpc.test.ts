import { TRPCError } from "@trpc/server";
import { asc, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "~/lib/db/schema";
import { createTestDatabase, seedSeasonTeams } from "~/lib/db/test-database";

const mocks = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("~/lib/db", () => ({
  get db() {
    return mocks.db;
  },
}));
vi.mock("~/lib/auth/auth", () => ({ auth: {} }));

const { t } = await import("~/trpc/init");
const { playoffRouter } = await import("./playoff.trpc");
const { autoSchedulePlayoffMatchups } = await import("~/lib/db/queries/playoff");

const seasonId = "season";
const categoryId = "mixed";

let test: Awaited<ReturnType<typeof createTestDatabase>>;

beforeEach(async () => {
  test = await createTestDatabase();
  mocks.db = test.db;
  await seedSeasonTeams(test.db, {
    seasonId,
    categoryId,
    teamIds: ["t1", "t2", "t3", "t4", "t5"],
  });
  // Play-in (t4 v t5) -> SF1 (t1 v winner); SF2 (t2 v t3); SFs -> third place and final.
  const matchup = (id: string, round: string) => ({
    id,
    label: id,
    round,
    seasonId,
    categoryId,
  });
  await test.db
    .insert(schema.playoffMatchup)
    .values([
      matchup("M1", "play-in"),
      matchup("SF1", "semifinal"),
      matchup("SF2", "semifinal"),
      matchup("Third", "third-place"),
      matchup("Final", "final"),
    ]);
  const slot = (
    matchupId: string,
    slotIndex: number,
    teamId: string | null,
    dependsOn: string | null = null,
    dependencyType = "winner",
  ) => ({
    id: `${matchupId}-${slotIndex}`,
    label: "",
    matchupId,
    slotIndex,
    teamId,
    dependsOn,
    dependencyType,
  });
  await test.db
    .insert(schema.playoffMatchupTeam)
    .values([
      slot("M1", 0, "t4"),
      slot("M1", 1, "t5"),
      slot("SF1", 0, "t1"),
      slot("SF1", 1, null, "M1"),
      slot("SF2", 0, "t2"),
      slot("SF2", 1, "t3"),
      slot("Third", 0, null, "SF1", "loser"),
      slot("Third", 1, null, "SF2", "loser"),
      slot("Final", 0, null, "SF1"),
      slot("Final", 1, null, "SF2"),
    ]);
});

afterEach(() => test.cleanup());

function save(
  matchupId: string,
  teamId: string,
  set: number,
  points: number | null,
  forceOverwrite?: boolean,
) {
  const caller = t.createCallerFactory(t.router(playoffRouter))({
    db: test.db,
    headers: new Headers(),
    session: { user: { role: "scorekeeper" } },
  } as never);
  return caller.saveSetScore({
    seasonId,
    matchupId,
    teamId,
    set,
    points,
    forceOverwrite,
  });
}

async function win(matchupId: string, winner: string, loser: string) {
  for (const set of [1, 2]) {
    await save(matchupId, winner, set, 25);
    await save(matchupId, loser, set, 20);
  }
}

async function bracket() {
  const slots = await test.db
    .select()
    .from(schema.playoffMatchupTeam)
    .orderBy(asc(schema.playoffMatchupTeam.id));
  const points = await test.db.select().from(schema.playoffPoint);
  return { slots, points };
}

async function teamIn(slotId: string) {
  return (await bracket()).slots.find((slot) => slot.id === slotId)?.teamId;
}

describe("playoff score propagation", () => {
  it("advances winners and losers and replaces them while later games are unscored", async () => {
    await win("SF2", "t2", "t3");
    expect([await teamIn("Final-1"), await teamIn("Third-1")]).toEqual(["t2", "t3"]);

    await win("M1", "t4", "t5");
    expect(await teamIn("SF1-1")).toBe("t4");

    // Flipping the result takes two sets; the winner is undecided in between.
    await save("M1", "t5", 1, 30);
    expect(await teamIn("SF1-1")).toBeNull();
    await save("M1", "t5", 2, 30);
    expect(await teamIn("SF1-1")).toBe("t5");
  });

  it("blocks a winner change with CONFLICT when a later game has scores", async () => {
    await win("M1", "t4", "t5");
    await win("SF1", "t4", "t1");
    await win("SF2", "t2", "t3");
    await win("Final", "t2", "t4");
    const before = await bracket();

    const error = await save("M1", "t5", 1, 30).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TRPCError);
    expect(error).toMatchObject({ code: "CONFLICT" });
    expect((error as TRPCError).message).toContain("SF1, Final");
    expect((error as TRPCError).message).not.toContain("Third");
    expect(await bracket()).toEqual(before);
  });

  it("allows score edits that keep the same winner", async () => {
    await win("M1", "t4", "t5");
    await win("SF1", "t4", "t1");

    await save("M1", "t5", 1, 23);

    const { points } = await bracket();
    expect(
      points.find((p) => p.matchupId === "M1" && p.teamId === "t5" && p.set === 1),
    ).toMatchObject({ points: 23 });
    expect(await teamIn("SF1-1")).toBe("t4");
  });

  it("clears every invalidated game when forced, and nothing else", async () => {
    await win("M1", "t4", "t5");
    await win("SF1", "t4", "t1");
    await win("SF2", "t2", "t3");
    await win("Final", "t2", "t4");

    await save("M1", "t5", 1, 30, true);
    await save("M1", "t5", 2, 30);

    const { points } = await bracket();
    expect(new Set(points.map((point) => point.matchupId))).toEqual(
      new Set(["M1", "SF2"]),
    );
    expect(await teamIn("SF1-1")).toBe("t5");
    expect([await teamIn("Final-0"), await teamIn("Third-0")]).toEqual([null, null]);
    expect([await teamIn("Final-1"), await teamIn("Third-1")]).toEqual(["t2", "t3"]);
  });

  it("blocks clearing a score that advanced a team into a scored game", async () => {
    await win("M1", "t4", "t5");
    await win("SF1", "t4", "t1");
    await win("SF2", "t2", "t3");
    await win("Final", "t2", "t4");
    const before = await bracket();

    const error = await save("M1", "t4", 2, null).catch((e: unknown) => e);

    expect(error).toMatchObject({ code: "CONFLICT" });
    expect((error as TRPCError).message).toContain("SF1, Final");
    expect(await bracket()).toEqual(before);
  });

  it("clears a score and everything it invalidates when forced", async () => {
    await win("M1", "t4", "t5");
    await win("SF1", "t4", "t1");
    await win("SF2", "t2", "t3");
    await win("Final", "t2", "t4");

    await save("M1", "t4", 2, null, true);

    const { points } = await bracket();
    expect(
      points
        .filter((point) => point.matchupId !== "SF2")
        .map((point) => `${point.matchupId}:${point.teamId}:${point.set}`)
        .sort(),
    ).toEqual(["M1:t4:1", "M1:t5:1", "M1:t5:2"]);
    expect([
      await teamIn("SF1-1"),
      await teamIn("Final-0"),
      await teamIn("Third-0"),
    ]).toEqual([null, null, null]);
    expect([await teamIn("Final-1"), await teamIn("Third-1")]).toEqual(["t2", "t3"]);
  });

  it("clears a score without asking while later games are unscored", async () => {
    await win("M1", "t4", "t5");

    await save("M1", "t4", 2, null);
    expect(await teamIn("SF1-1")).toBeNull();

    // A retry after a lost response finds nothing left to clear.
    const before = await bracket();
    await save("M1", "t4", 2, null);
    expect(await bracket()).toEqual(before);
  });

  it("rolls a forced clear back when it can't finish", async () => {
    await win("M1", "t4", "t5");
    await win("SF1", "t4", "t1");
    await test.client.execute(`
      CREATE TRIGGER fail_advance BEFORE UPDATE ON playoff_matchup_team
      BEGIN SELECT RAISE(ABORT, 'advance failed'); END;
    `);
    const before = await bracket();

    await expect(save("M1", "t4", 2, null, true)).rejects.toThrow();

    expect(await bracket()).toEqual(before);
  });

  it("rolls the score back when advancing a team fails", async () => {
    await win("M1", "t4", "t5").catch(() => undefined);
    await test.client.execute(`
      CREATE TRIGGER fail_advance BEFORE UPDATE ON playoff_matchup_team
      BEGIN SELECT RAISE(ABORT, 'advance failed'); END;
    `);
    const before = await bracket();

    await expect(save("M1", "t5", 1, 30)).rejects.toThrow();

    expect(await bracket()).toEqual(before);
  });

  it("advances the winner when both teams' scores arrive at once", async () => {
    await Promise.all([
      save("M1", "t4", 1, 25),
      save("M1", "t5", 1, 20),
      save("M1", "t4", 2, 25),
      save("M1", "t5", 2, 20),
    ]);

    expect(await teamIn("SF1-1")).toBe("t4");
  });
});

describe("playoff score refusals", () => {
  it("is NOT_FOUND for a missing matchup", async () => {
    await expect(save("gone", "t4", 1, 25)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("is BAD_REQUEST for a team outside the matchup", async () => {
    await expect(save("M1", "t1", 1, 25)).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("stays INTERNAL_SERVER_ERROR for database failures, so they are retried", async () => {
    await test.client.execute(`
      CREATE TRIGGER fail_score BEFORE INSERT ON playoff_point
      BEGIN SELECT RAISE(ABORT, 'database unavailable'); END;
    `);
    await expect(save("M1", "t4", 1, 25)).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
  });

  it("names the third-place game in English", async () => {
    await test.db
      .update(schema.playoffMatchup)
      .set({ label: "Tercer Lugar" })
      .where(eq(schema.playoffMatchup.id, "Third"));
    await win("M1", "t4", "t5");
    await win("SF1", "t1", "t4");
    await save("Third", "t4", 1, 25);

    const error = await save("M1", "t5", 1, 30).catch((e: unknown) => e);

    expect((error as TRPCError).message).toContain("SF1, Third Place");
  });
});

describe("playoff auto-scheduling", () => {
  it("saves all placements or none", async () => {
    await test.db.insert(schema.playoffScheduleEvent).values(
      ["2027-06-05", "2027-06-12", "2027-06-13"].map((date) => ({
        id: date,
        name: date,
        startTime: `${date}T16:00`,
        seasonId,
      })),
    );
    await test.client.execute(`
      CREATE TRIGGER fail_semifinal BEFORE UPDATE ON playoff_matchup WHEN NEW.id = 'SF2'
      BEGIN SELECT RAISE(ABORT, 'placement failed'); END;
    `);
    const placed = async () =>
      (await test.db.select().from(schema.playoffMatchup)).filter((m) => m.eventId);

    await expect(autoSchedulePlayoffMatchups(test.db, seasonId)).rejects.toThrow();
    expect(await placed()).toEqual([]);

    await test.client.execute("DROP TRIGGER fail_semifinal");
    expect(await autoSchedulePlayoffMatchups(test.db, seasonId)).toEqual({
      scheduledCount: 5,
      unscheduledCount: 0,
    });
    expect(await placed()).toHaveLength(5);
  });
});
