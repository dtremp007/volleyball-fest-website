import { TRPCError, type TRPCRouterRecord } from "@trpc/server";
import { z } from "zod";
import { db } from "~/lib/db";
import {
  autoSchedulePlayoffMatchups,
  clearPlayoffGraph,
  createDefaultPlayoffScheduleEvents,
  generatePlayoffGraph,
  getPlayoffEventMatchupsWithScores,
  getPlayoffEventWithMatchupsById,
  getPlayoffGraph,
  getPlayoffGraphsBySeason,
  getPlayoffScheduleEventsBySeasonId,
  getPlayoffScheduleMatchupsBySeasonId,
  hasPlayoffScores,
  PlayoffDownstreamScoresError,
  savePlayoffSchedule,
  savePlayoffSetScore,
} from "~/lib/db/queries/playoff";
import { clearPlayoffSetScore } from "~/lib/db/queries/playoff-score";
import { playoffFormatEnum } from "~/lib/db/schema";
import { buildPlayoffScheduleBuilderStateResponse } from "~/lib/schedule/playoff-builder-state";
import { permix, protectedProcedure } from "~/trpc/init";

const playoffCategoryInput = z.object({
  seasonId: z.string(),
  categoryId: z.string(),
});

const generatePlayoffInput = playoffCategoryInput.extend({
  format: z.enum(playoffFormatEnum),
});

export const playoffRouter = {
  getScheduleEvents: protectedProcedure
    .use(permix.checkMiddleware("score.update"))
    .input(z.object({ seasonId: z.string() }))
    .query(async ({ input }) => {
      return await getPlayoffScheduleEventsBySeasonId(db, input.seasonId);
    }),

  getEventMatchupsForScoring: protectedProcedure
    .use(permix.checkMiddleware("score.update"))
    .input(z.object({ eventId: z.string() }))
    .query(async ({ input }) => {
      return await getPlayoffEventMatchupsWithScores(db, input.eventId);
    }),

  getEventById: protectedProcedure
    .use(permix.checkMiddleware("score.update"))
    .input(z.object({ eventId: z.string() }))
    .query(async ({ input }) => {
      return await getPlayoffEventWithMatchupsById(db, input.eventId);
    }),

  getScheduleBuilderState: protectedProcedure
    .use(permix.checkMiddleware("playoff.build"))
    .input(z.object({ seasonId: z.string() }))
    .query(async ({ input }) => {
      const [matchups, events] = await Promise.all([
        getPlayoffScheduleMatchupsBySeasonId(db, input.seasonId),
        getPlayoffScheduleEventsBySeasonId(db, input.seasonId),
      ]);

      return buildPlayoffScheduleBuilderStateResponse(matchups, events);
    }),

  getSeasonGraphs: protectedProcedure
    .use(permix.checkMiddleware("playoff.read"))
    .input(z.object({ seasonId: z.string() }))
    .query(async ({ input }) => {
      return await getPlayoffGraphsBySeason(db, input.seasonId);
    }),

  getGraph: protectedProcedure
    .use(permix.checkMiddleware("playoff.read"))
    .input(playoffCategoryInput)
    .query(async ({ input }) => {
      const [graph, hasScores] = await Promise.all([
        getPlayoffGraph(db, input),
        hasPlayoffScores(db, input),
      ]);

      return {
        ...graph,
        hasScores,
      };
    }),

  generate: protectedProcedure
    .use(permix.checkMiddleware("playoff.build"))
    .input(generatePlayoffInput)
    .mutation(async ({ input }) => {
      return await generatePlayoffGraph(db, input);
    }),

  clear: protectedProcedure
    .use(permix.checkMiddleware("playoff.build"))
    .input(playoffCategoryInput)
    .mutation(async ({ input }) => {
      await clearPlayoffGraph(db, input);
      return { ok: true };
    }),

  createDefaultScheduleEvents: protectedProcedure
    .use(permix.checkMiddleware("playoff.build"))
    .input(z.object({ seasonId: z.string() }))
    .mutation(async ({ input }) => {
      const events = await createDefaultPlayoffScheduleEvents(db, input.seasonId);
      return { eventsCreated: events.length, events };
    }),

  regenerateSchedule: protectedProcedure
    .use(permix.checkMiddleware("playoff.build"))
    .input(z.object({ seasonId: z.string() }))
    .mutation(async ({ input }) => {
      return await autoSchedulePlayoffMatchups(db, input.seasonId);
    }),

  saveSchedule: protectedProcedure
    .use(permix.checkMiddleware("playoff.build"))
    .input(
      z.object({
        seasonId: z.string(),
        events: z.array(
          z.object({
            id: z.string(),
            name: z.string(),
            date: z.string(),
            startTime: z.string().optional(),
          }),
        ),
        matchups: z.array(
          z.object({
            id: z.string(),
            eventId: z.string().nullable(),
            courtId: z.string().nullable(),
            slotIndex: z.number().nullable(),
          }),
        ),
      }),
    )
    .mutation(async ({ input }) => {
      await savePlayoffSchedule(db, input);
      return { success: true };
    }),

  saveSetScore: protectedProcedure
    .use(permix.checkMiddleware("score.update"))
    .input(
      z.object({
        seasonId: z.string(),
        matchupId: z.string(),
        teamId: z.string(),
        set: z.number().int().positive(),
        points: z.number().int().min(0).nullable(),
        forceOverwrite: z.boolean().optional(),
      }),
    )
    .mutation(async ({ input }) => {
      const { points, ...cell } = input;
      try {
        if (points === null) {
          await clearPlayoffSetScore(db, cell);
        } else {
          await savePlayoffSetScore(db, { ...cell, points });
        }
      } catch (error) {
        if (error instanceof PlayoffDownstreamScoresError) {
          throw new TRPCError({ code: "CONFLICT", message: error.message });
        }
        throw error;
      }
      return { success: true };
    }),
} satisfies TRPCRouterRecord;
