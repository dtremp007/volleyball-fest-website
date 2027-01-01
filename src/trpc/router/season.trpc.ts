import type { TRPCRouterRecord } from "@trpc/server";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { db } from "~/lib/db";
import {
  createSeason,
  deleteSeason,
  getPublicSeasonContext,
  getSeasonById,
  getSeasonByState,
  getSeasons,
  updateSeason,
  updateSeasonState,
} from "~/lib/db/queries/season";
import { permix, protectedProcedure, publicProcedure } from "~/trpc/init";
import {
  createSeasonSchema,
  seasonStateEnum,
  updateSeasonSchema,
} from "~/validators/season.validators";

type Season = Awaited<ReturnType<typeof getSeasonById>>;

// Valid state transitions: defines which states can transition to which
const validStateTransitions: Record<string, string[]> = {
  draft: ["signup_open"],
  signup_open: ["signup_closed", "active"],
  signup_closed: ["signup_open", "active"],
  active: ["completed"],
  completed: [], // Terminal state
};

export const seasonRouter = {
  getAll: protectedProcedure
    .use(permix.checkMiddleware("season.read"))
    .query(async () => {
      return await getSeasons(db);
    }),

  getPublicContext: publicProcedure.query(async () => {
    return await getPublicSeasonContext(db);
  }),

  getById: protectedProcedure
    .use(permix.checkMiddleware("season.read"))
    .input(z.object({ id: z.string() }))
    .query(async ({ input }): Promise<Season | null> => {
      // Query data can't be undefined; null lets the season layout redirect.
      return (await getSeasonById(db, input.id)) ?? null;
    }),

  getByState: publicProcedure
    .input(z.object({ state: seasonStateEnum }))
    .query(async ({ input }) => {
      return await getSeasonByState(db, input.state);
    }),

  create: protectedProcedure
    .use(permix.checkMiddleware("season.create"))
    .input(createSeasonSchema)
    .mutation(async ({ input }) => {
      try {
        return await createSeason(db, input);
      } catch (error) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: error instanceof Error ? error.message : "Season could not be created",
        });
      }
    }),

  update: protectedProcedure
    .use(permix.checkMiddleware("season.update"))
    .input(z.object({ id: z.string(), data: updateSeasonSchema }))
    .mutation(async ({ input }) => {
      return await updateSeason(db, input.id, input.data);
    }),

  updateState: protectedProcedure
    .use(permix.checkMiddleware("season.manageState"))
    .input(z.object({ id: z.string(), state: seasonStateEnum }))
    .mutation(async ({ input }) => {
      // Get current season to validate transition
      const currentSeason = await getSeasonById(db, input.id);

      if (!currentSeason) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Season not found",
        });
      }

      const currentState = currentSeason.state ?? "draft";
      const allowedTransitions = validStateTransitions[currentState] ?? [];

      if (!allowedTransitions.includes(input.state)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Cannot transition from '${currentState}' to '${input.state}'. Allowed transitions: ${allowedTransitions.join(", ") || "none"}`,
        });
      }

      if (input.state === "active" || input.state === "signup_open") {
        const existing = await getSeasonByState(db, input.state);
        if (existing && existing.id !== input.id) {
          throw new TRPCError({
            code: "CONFLICT",
            message: `Only one season can be ${input.state === "active" ? "active" : "open for sign-up"} at a time.`,
          });
        }
      }

      return await updateSeasonState(db, input.id, input.state);
    }),

  delete: protectedProcedure
    .use(permix.checkMiddleware("season.delete"))
    .input(z.object({ id: z.string() }))
    .mutation(async ({ input }) => {
      return await deleteSeason(db, input.id);
    }),
} satisfies TRPCRouterRecord;
