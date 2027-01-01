import { createClient } from "@libsql/client";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { drizzle } from "drizzle-orm/libsql";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Database } from "~/lib/db";
import * as schema from "~/lib/db/schema";

/**
 * Test only: a throwaway database file with the current Drizzle schema. Built from the
 * schema because the migration history can't be replayed onto an empty database.
 */
export async function createTestDatabase() {
  const directory = mkdtempSync(join(tmpdir(), "vf-test-"));
  const client = createClient({ url: `file:${join(directory, "database.sqlite")}` });
  // Same journal mode as Turso, where readers don't block a commit.
  await client.execute("PRAGMA journal_mode=WAL");
  const db = drizzle({ client, schema, casing: "snake_case" });
  const [empty, current] = await Promise.all([
    generateSQLiteDrizzleJson({}, undefined, "snake_case"),
    generateSQLiteDrizzleJson(schema, undefined, "snake_case"),
  ]);
  await client.executeMultiple(
    (await generateSQLiteMigration(empty, current)).join("\n"),
  );

  return {
    client,
    db: db as unknown as Database,
    cleanup: () => {
      client.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

export async function seedSeasonTeams(
  db: Database,
  params: { seasonId: string; categoryId: string; teamIds: string[] },
) {
  const { seasonId, categoryId, teamIds } = params;
  await db.insert(schema.season).values({
    id: seasonId,
    name: seasonId,
    startDate: "2027-01-01",
    endDate: "2027-06-01",
  });
  await db
    .insert(schema.category)
    .values({ id: categoryId, name: categoryId, description: "" });
  const details = {
    logoUrl: "",
    categoryId,
    captainName: "",
    captainPhone: "",
    coCaptainName: "",
    coCaptainPhone: "",
    unavailableDates: "",
    comingFrom: "",
  };
  await db
    .insert(schema.team)
    .values(teamIds.map((id) => ({ id, name: id, ...details })));
  await db
    .insert(schema.seasonTeam)
    .values(teamIds.map((teamId) => ({ seasonId, teamId, name: teamId, ...details })));
}
