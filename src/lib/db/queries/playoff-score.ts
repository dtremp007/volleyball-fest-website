import { and, eq } from "drizzle-orm";
import type { Database } from "~/lib/db";
import { savePlayoffSetScore } from "~/lib/db/queries/playoff";
import * as schema from "~/lib/db/schema";

/**
 * Removes one team's score for a set and takes back any bracket advancement it earned.
 *
 * Nobody wins a tied set, so levelling it through `savePlayoffSetScore` re-runs the
 * bracket propagation exactly as if the score were gone. The row is deleted afterwards.
 */
export async function clearPlayoffSetScore(
  db: Database,
  params: { seasonId: string; matchupId: string; teamId: string; set: number },
) {
  const setPoints = await db
    .select({ teamId: schema.playoffPoint.teamId, points: schema.playoffPoint.points })
    .from(schema.playoffPoint)
    .where(
      and(
        eq(schema.playoffPoint.seasonId, params.seasonId),
        eq(schema.playoffPoint.matchupId, params.matchupId),
        eq(schema.playoffPoint.set, params.set),
      ),
    );

  if (!setPoints.some((point) => point.teamId === params.teamId)) return;

  const opponent = setPoints.find((point) => point.teamId !== params.teamId);
  // Without an opponent score the set was never decided, so nothing advanced from it.
  if (opponent) await savePlayoffSetScore(db, { ...params, points: opponent.points });

  await db
    .delete(schema.playoffPoint)
    .where(
      and(
        eq(schema.playoffPoint.seasonId, params.seasonId),
        eq(schema.playoffPoint.matchupId, params.matchupId),
        eq(schema.playoffPoint.teamId, params.teamId),
        eq(schema.playoffPoint.set, params.set),
      ),
    );
}
