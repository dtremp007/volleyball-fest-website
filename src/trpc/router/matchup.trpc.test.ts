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
const { matchupRouter } = await import("./matchup.trpc");

const seasonId = "season";

let test: Awaited<ReturnType<typeof createTestDatabase>>;

beforeEach(async () => {
  test = await createTestDatabase();
  mocks.db = test.db;
  await seedSeasonTeams(test.db, {
    seasonId,
    categoryId: "mixed",
    teamIds: ["t1", "t2", "t3"],
  });
  await test.db
    .insert(schema.matchup)
    .values({ id: "m1", teamAId: "t1", teamBId: "t2", seasonId });
});

afterEach(() => test.cleanup());

function save(matchupId: string, teamId: string) {
  const caller = t.createCallerFactory(t.router(matchupRouter))({
    db: test.db,
    headers: new Headers(),
    session: { user: { role: "scorekeeper" } },
  } as never);
  return caller.saveSetScore({ seasonId, matchupId, teamId, set: 1, points: 25 });
}

describe("saveSetScore", () => {
  it("saves a score", async () => {
    await expect(save("m1", "t1")).resolves.toEqual({ success: true });
    expect(await test.db.select().from(schema.points)).toMatchObject([
      { matchupId: "m1", teamId: "t1", set: 1, points: 25 },
    ]);
  });

  it("is NOT_FOUND for a missing matchup", async () => {
    await expect(save("gone", "t1")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("is BAD_REQUEST for a team outside the matchup", async () => {
    await expect(save("m1", "t3")).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("stays INTERNAL_SERVER_ERROR for database failures, so they are retried", async () => {
    await test.client.execute(`
      CREATE TRIGGER fail_score BEFORE INSERT ON points
      BEGIN SELECT RAISE(ABORT, 'database unavailable'); END;
    `);
    await expect(save("m1", "t1")).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
  });
});
