import type { TRPCRouterRecord } from "@trpc/server";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { env } from "~/env/server";
import { db } from "~/lib/db";
import { getPublicSeasonContext } from "~/lib/db/queries/season";
import {
  copyTeamsToSeason,
  createTeamRegistration,
  getPublicTeamById,
  getPublicTeamsBySeasonId,
  getTeamForSeason,
  getTeamsBySeasonId,
  removeTeamFromSeason,
  updateTeamForSeason,
  updateTeamHasPaid,
  updateTeamIsFarAway,
  updateTeamsCategory,
} from "~/lib/db/queries/team";
import { normalizeUnavailableDates } from "~/lib/unavailable-dates";
import { isStoredLogoUrl } from "~/lib/uploads/logo-url";
import { permix, protectedProcedure, publicProcedure } from "~/trpc/init";
import {
  adminTeamUpdateSchema,
  signupFormSchema,
} from "~/validators/signup-form.validators";

function normalizeTeamInput<
  T extends { unavailableDates: string[]; comingFrom?: string },
>(input: T) {
  return {
    ...input,
    unavailableDates: normalizeUnavailableDates(input.unavailableDates),
    comingFrom: input.comingFrom ?? "",
  };
}

export const teamRouter = {
  list: protectedProcedure
    .use(permix.checkMiddleware("team.read"))
    .input(z.object({ seasonId: z.string(), categoryId: z.string().optional() }))
    .query(async ({ input }) => {
      return await getTeamsBySeasonId(db, input.seasonId, input.categoryId);
    }),

  // Season lookup + teams in one request, so /equipos needs no client waterfall.
  listPublicCurrent: publicProcedure.query(async () => {
    const { teamsSeason } = await getPublicSeasonContext(db);
    return teamsSeason ? await getPublicTeamsBySeasonId(db, teamsSeason.id) : [];
  }),

  getPublicById: publicProcedure
    .input(z.object({ seasonId: z.string(), teamId: z.string() }))
    .query(async ({ input }) => {
      return await getPublicTeamById(db, input.seasonId, input.teamId);
    }),

  getForSeason: protectedProcedure
    .use(permix.checkMiddleware("team.read"))
    .input(z.object({ seasonId: z.string(), teamId: z.string() }))
    .query(async ({ input }) => {
      return await getTeamForSeason(db, input.seasonId, input.teamId);
    }),

  register: publicProcedure.input(signupFormSchema).mutation(async ({ input }) => {
    const { registrationSeason } = await getPublicSeasonContext(db);
    if (!registrationSeason) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Team registration is currently closed.",
      });
    }

    if (!isStoredLogoUrl(input.logoUrl, env.R2_PUBLIC_URL)) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "La imagen del logo no es válida",
      });
    }

    const { acceptTerms: _acceptTerms, acceptCost: _acceptCost, ...details } = input;
    void _acceptTerms;
    void _acceptCost;
    const result = await createTeamRegistration(
      db,
      registrationSeason.id,
      normalizeTeamInput(details),
    );
    return { success: true, ...result };
  }),

  updateForSeason: protectedProcedure
    .use(permix.checkMiddleware("team.update"))
    .input(
      z.object({
        seasonId: z.string(),
        teamId: z.string(),
        data: adminTeamUpdateSchema,
      }),
    )
    .mutation(async ({ input }) => {
      const { logoUrl } = input.data;
      if (!isStoredLogoUrl(logoUrl, env.R2_PUBLIC_URL)) {
        // Older logos may live elsewhere; they only have to stay as they are.
        const existing = await getTeamForSeason(db, input.seasonId, input.teamId);
        if (existing?.logoUrl !== logoUrl) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Upload the logo instead of linking to another site.",
          });
        }
      }

      await updateTeamForSeason(
        db,
        input.seasonId,
        input.teamId,
        normalizeTeamInput(input.data),
      );
      return { success: true };
    }),

  copyToSeason: protectedProcedure
    .use(permix.checkMiddleware("team.update"))
    .input(
      z.object({
        sourceSeasonId: z.string(),
        targetSeasonId: z.string(),
        teamIds: z.array(z.string()),
      }),
    )
    .mutation(async ({ input }) => {
      return await copyTeamsToSeason(
        db,
        input.sourceSeasonId,
        input.targetSeasonId,
        input.teamIds,
      );
    }),

  moveToCategory: protectedProcedure
    .use(permix.checkMiddleware("team.update"))
    .input(
      z.object({
        seasonId: z.string(),
        teamIds: z.array(z.string()).min(1),
        categoryId: z.string(),
      }),
    )
    .mutation(async ({ input }) => {
      return await updateTeamsCategory(
        db,
        input.seasonId,
        input.teamIds,
        input.categoryId,
      );
    }),

  removeFromSeason: protectedProcedure
    .use(permix.checkMiddleware("team.update"))
    .input(z.object({ seasonId: z.string(), teamId: z.string() }))
    .mutation(async ({ input }) => {
      try {
        return await removeTeamFromSeason(db, input.seasonId, input.teamId);
      } catch (error) {
        throw new TRPCError({
          code: "CONFLICT",
          message: error instanceof Error ? error.message : "Team could not be removed.",
        });
      }
    }),

  updateIsFarAway: protectedProcedure
    .use(permix.checkMiddleware("team.update"))
    .input(z.object({ seasonId: z.string(), teamId: z.string(), isFarAway: z.boolean() }))
    .mutation(async ({ input }) => {
      await updateTeamIsFarAway(db, input.seasonId, input.teamId, input.isFarAway);
      return { success: true };
    }),

  updateHasPaid: protectedProcedure
    .use(permix.checkMiddleware("team.update"))
    .input(z.object({ seasonId: z.string(), teamId: z.string(), hasPaid: z.boolean() }))
    .mutation(async ({ input }) => {
      await updateTeamHasPaid(db, input.seasonId, input.teamId, input.hasPaid);
      return { success: true };
    }),
} satisfies TRPCRouterRecord;
