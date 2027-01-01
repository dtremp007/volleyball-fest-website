import { asc, eq } from "drizzle-orm";
import type { Database } from "~/lib/db";
import * as schema from "~/lib/db/schema";

/**
 * Get all groups for a season, ordered by category then name
 */
export async function getGroupsBySeason(db: Database, seasonId: string) {
  return await db
    .select({
      id: schema.group.id,
      name: schema.group.name,
      seasonId: schema.group.seasonId,
      categoryId: schema.group.categoryId,
      gamesPerTeam: schema.group.gamesPerTeam,
    })
    .from(schema.group)
    .where(eq(schema.group.seasonId, seasonId))
    .orderBy(asc(schema.group.categoryId), asc(schema.group.name));
}
