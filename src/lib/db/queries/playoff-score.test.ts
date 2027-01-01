import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { Database } from "~/lib/db";
import { savePlayoffSetScore } from "~/lib/db/queries/playoff";
import { saveSetScore } from "~/lib/db/queries/schedule";
import * as schema from "~/lib/db/schema";
import { clearPlayoffSetScore } from "./playoff-score";

let client: ReturnType<typeof createClient>;
let db: Database;
let testDirectory: string;

beforeEach(async () => {
  testDirectory = mkdtempSync(join(tmpdir(), "vf-playoff-score-test-"));
  client = createClient({ url: `file:${join(testDirectory, "database.sqlite")}` });
  await client.executeMultiple(`
    CREATE TABLE matchup (id text PRIMARY KEY, team_a_id text NOT NULL, team_b_id text NOT NULL, season_id text NOT NULL, event_id text, court_id text, slot_index integer, duration integer DEFAULT 45 NOT NULL, best_of integer DEFAULT 3 NOT NULL);
    CREATE TABLE points (team_id text NOT NULL, season_id text NOT NULL, matchup_id text NOT NULL, "set" integer DEFAULT 1 NOT NULL, points integer NOT NULL, PRIMARY KEY (matchup_id, team_id, "set"));
    CREATE TABLE playoff_matchup (id text PRIMARY KEY, season_id text NOT NULL, category_id text NOT NULL, label text NOT NULL, round text NOT NULL, best_of integer DEFAULT 3 NOT NULL, event_id text, court_id text, slot_index integer, duration integer DEFAULT 60 NOT NULL);
    CREATE TABLE playoff_matchup_team (id text PRIMARY KEY, matchup_id text NOT NULL, slot_index integer NOT NULL, team_id text, label text NOT NULL, depends_on text, dependency_type text DEFAULT 'winner' NOT NULL);
    CREATE TABLE playoff_point (team_id text NOT NULL, season_id text NOT NULL, matchup_id text NOT NULL, "set" integer DEFAULT 1 NOT NULL, points integer NOT NULL, PRIMARY KEY (matchup_id, team_id, "set"));
    INSERT INTO matchup (id, team_a_id, team_b_id, season_id) VALUES ('game', 'a', 'b', 's');
    INSERT INTO playoff_matchup (id, season_id, category_id, label, round, best_of) VALUES ('semi', 's', 'c', 'SF1', 'semifinal', 1), ('final', 's', 'c', 'F', 'final', 1);
    INSERT INTO playoff_matchup_team VALUES ('semi-a', 'semi', 0, 'a', 'A', NULL, 'winner'), ('semi-b', 'semi', 1, 'b', 'B', NULL, 'winner'), ('final-a', 'final', 0, NULL, 'Winner SF1', 'semi', 'winner');
  `);
  db = drizzle({ client, schema, casing: "snake_case" }) as unknown as Database;
});

afterEach(() => {
  client.close();
  rmSync(testDirectory, { recursive: true, force: true });
});

const finalist = async () =>
  (await client.execute("SELECT team_id FROM playoff_matchup_team WHERE id = 'final-a'"))
    .rows[0].team_id;

it("clears a playoff score and takes back the advancement it earned", async () => {
  const semi = { seasonId: "s", matchupId: "semi", set: 1 };
  await savePlayoffSetScore(db, { ...semi, teamId: "a", points: 25 });
  await savePlayoffSetScore(db, { ...semi, teamId: "b", points: 20 });
  expect(await finalist()).toBe("a");

  await clearPlayoffSetScore(db, { ...semi, teamId: "a" });
  expect(await finalist()).toBeNull();
  const points = await client.execute("SELECT team_id, points FROM playoff_point");
  expect(points.rows.map((row) => [row.team_id, row.points])).toEqual([["b", 20]]);

  // Repeating a clear whose response got lost is harmless.
  await clearPlayoffSetScore(db, { ...semi, teamId: "a" });
  await clearPlayoffSetScore(db, { ...semi, teamId: "b" });
  expect((await client.execute("SELECT * FROM playoff_point")).rows).toHaveLength(0);
});

it("clears only the given regular-season score", async () => {
  const game = { seasonId: "s", matchupId: "game", set: 1 };
  await saveSetScore(db, { ...game, teamId: "a", points: 25 });
  await saveSetScore(db, { ...game, teamId: "b", points: 20 });
  await saveSetScore(db, { ...game, teamId: "a", points: null });
  const points = await client.execute("SELECT team_id, points FROM points");
  expect(points.rows.map((row) => [row.team_id, row.points])).toEqual([["b", 20]]);
  await expect(
    saveSetScore(db, { ...game, seasonId: "other", teamId: "b", points: null }),
  ).rejects.toThrow("Matchup not found");
});
