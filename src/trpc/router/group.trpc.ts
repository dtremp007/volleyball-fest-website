import type { TRPCRouterRecord } from "@trpc/server";
import { z } from "zod";
import { db } from "~/lib/db";
import { getGroupsBySeason } from "~/lib/db/queries/group";
import { permix, protectedProcedure } from "~/trpc/init";

export const groupRouter = {
  /**
   * List all groups for a season (all categories)
   */
  listForSeason: protectedProcedure
    .use(permix.checkMiddleware("team.update"))
    .input(z.object({ seasonId: z.string() }))
    .query(async ({ input }) => {
      return await getGroupsBySeason(db, input.seasonId);
    }),
} satisfies TRPCRouterRecord;
