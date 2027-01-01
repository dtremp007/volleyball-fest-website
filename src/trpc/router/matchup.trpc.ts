import { TRPCError, type TRPCRouterRecord } from "@trpc/server";
import { format } from "date-fns";
import { z } from "zod";
import { db } from "~/lib/db";
import {
  getPublicTeamSchedule,
  getPublicUnifiedSchedule,
} from "~/lib/db/queries/public-schedule";
import {
  assertSeasonHasNoScores,
  autoScheduleMatchups,
  CategoryHasScoresError,
  clearMatchupPlacementsForSeason,
  configureCategoryGroupsAndGenerateMatchups,
  createEvent,
  createMatchup,
  deleteEvent,
  deleteMatchup,
  deleteMatchupsForSeason,
  generateMatchupsForSeason,
  getEventMatchupsWithScores,
  getEventsBySeasonId,
  getEventWithMatchupsById,
  getMatchupsBySeasonId,
  getPublicSchedule,
  getStandingsBySeasonId,
  hasMatchupsForSeason,
  MatchupHasScoresError,
  MatchupNotFoundError,
  saveMatchupScorecard,
  saveSchedule,
  saveSetScore,
  ScoredMatchupMovedError,
  SeasonHasScoresError,
  updateMatchupTeams,
} from "~/lib/db/queries/schedule";
import {
  resolveScheduleWeightsForSeason,
  setActiveSchedulePreset,
} from "~/lib/db/queries/schedule-preset";
import { buildScheduleBuilderStateResponse } from "~/lib/schedule/builder-state";
import { combineDateAndTime } from "~/lib/schedule/slot-times";
import { getScheduleTemplateForDate } from "~/lib/schedule/weekday-templates";
import { permix, protectedProcedure, publicProcedure } from "~/trpc/init";
import { generateCategoryGroupsSchema } from "~/validators/group.validators";
import {
  createMatchupSchema,
  deleteMatchupSchema,
  updateMatchupTeamsSchema,
} from "~/validators/matchup.validators";
import { partialSchedulingWeightsSchema } from "~/validators/scheduling.validators";

function mapMatchupMutationError(error: unknown): never {
  if (
    error instanceof MatchupHasScoresError ||
    error instanceof CategoryHasScoresError ||
    error instanceof SeasonHasScoresError
  ) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: error.message,
    });
  }
  if (error instanceof MatchupNotFoundError) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: error.message,
    });
  }
  if (error instanceof Error) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: error.message,
    });
  }
  throw error;
}

export const matchupRouter = {
  getStandings: publicProcedure
    .input(z.object({ seasonId: z.string() }))
    .query(async ({ input }) => {
      return await getStandingsBySeasonId(db, input.seasonId);
    }),

  /**
   * Public: Get schedule for public display
   */
  getPublicSchedule: publicProcedure
    .input(
      z.object({
        seasonId: z.string(),
        upcomingOnly: z.boolean().optional(),
        limit: z.number().optional(),
      }),
    )
    .query(async ({ input }) => {
      return await getPublicSchedule(db, input.seasonId, {
        upcomingOnly: input.upcomingOnly,
        limit: input.limit,
      });
    }),

  getPublicUnifiedSchedule: publicProcedure
    .input(
      z.object({
        seasonId: z.string(),
        upcomingOnly: z.boolean().optional(),
        limit: z.number().optional(),
      }),
    )
    .query(async ({ input }) => {
      return await getPublicUnifiedSchedule(db, input.seasonId, {
        upcomingOnly: input.upcomingOnly,
        limit: input.limit,
      });
    }),

  /**
   * Public: every scheduled game for one team (team detail page)
   */
  getPublicTeamSchedule: publicProcedure
    .input(z.object({ seasonId: z.string(), teamId: z.string() }))
    .query(async ({ input }) => {
      return await getPublicTeamSchedule(db, input.seasonId, input.teamId);
    }),

  /**
   * Get event matchups with scores for scoring table (auth required)
   */
  getEventMatchupsForScoring: protectedProcedure
    .use(permix.checkMiddleware("score.update"))
    .input(z.object({ eventId: z.string() }))
    .query(async ({ input }) => {
      const result = await getEventMatchupsWithScores(db, input.eventId);
      if (!result) return null;
      return result;
    }),

  /**
   * Get a single event with matchups (for PDF/image generation)
   */
  getEventById: protectedProcedure
    .use(permix.checkMiddleware("score.update"))
    .input(z.object({ eventId: z.string() }))
    .query(async ({ input }) => {
      return await getEventWithMatchupsById(db, input.eventId);
    }),

  /**
   * Get all matchups and events for a season
   */
  getBySeasonId: protectedProcedure
    .use(permix.checkMiddleware("season.read"))
    .input(z.object({ seasonId: z.string() }))
    .query(async ({ input }) => {
      const [matchups, events] = await Promise.all([
        getMatchupsBySeasonId(db, input.seasonId),
        getEventsBySeasonId(db, input.seasonId),
      ]);

      // Group matchups by category
      const matchupsByCategory = matchups.reduce(
        (acc, matchup) => {
          if (!acc[matchup.category]) acc[matchup.category] = [];
          acc[matchup.category].push(matchup);
          return acc;
        },
        {} as Record<string, typeof matchups>,
      );

      // Separate scheduled vs unscheduled
      const scheduled = matchups.filter((m) => m.eventId !== null);
      const unscheduled = matchups.filter((m) => m.eventId === null);

      return {
        hasMatchups: matchups.length > 0,
        matchups,
        matchupsByCategory,
        scheduled,
        unscheduled,
        events,
        categories: Object.keys(matchupsByCategory),
      };
    }),

  /**
   * Nested schedule builder state (events, courts, unscheduled pool).
   */
  getScheduleBuilderState: protectedProcedure
    .use(permix.checkMiddleware("schedule.build"))
    .input(z.object({ seasonId: z.string() }))
    .query(async ({ input }) => {
      const [matchups, events] = await Promise.all([
        getMatchupsBySeasonId(db, input.seasonId),
        getEventsBySeasonId(db, input.seasonId),
      ]);

      return buildScheduleBuilderStateResponse(matchups, events);
    }),

  /**
   * Check if matchups exist for a season
   */
  hasMatchups: protectedProcedure
    .use(permix.checkMiddleware("schedule.build"))
    .input(z.object({ seasonId: z.string() }))
    .query(async ({ input }) => {
      return await hasMatchupsForSeason(db, input.seasonId);
    }),

  /**
   * Generate round-robin matchups for a season
   */
  generate: protectedProcedure
    .use(permix.checkMiddleware("schedule.build"))
    .input(z.object({ seasonId: z.string() }))
    .mutation(async ({ input }) => {
      // Check if matchups already exist
      const exists = await hasMatchupsForSeason(db, input.seasonId);
      if (exists) {
        throw new Error("Matchups already exist for this season");
      }

      const count = await generateMatchupsForSeason(db, input.seasonId);
      return { generated: count };
    }),

  /**
   * Configure groups and generate matchups for a single category.
   * Replaces only that category's groups and matchups.
   */
  generateForCategory: protectedProcedure
    .use(permix.checkMiddleware("schedule.build"))
    .input(generateCategoryGroupsSchema)
    .mutation(async ({ input }) => {
      try {
        return await configureCategoryGroupsAndGenerateMatchups(db, input);
      } catch (error) {
        if (error instanceof CategoryHasScoresError) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: error.message,
          });
        }
        if (error instanceof Error) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: error.message,
          });
        }
        throw error;
      }
    }),

  create: protectedProcedure
    .use(permix.checkMiddleware("schedule.build"))
    .input(createMatchupSchema)
    .mutation(async ({ input }) => {
      try {
        return await createMatchup(db, input);
      } catch (error) {
        throw mapMatchupMutationError(error);
      }
    }),

  updateTeams: protectedProcedure
    .use(permix.checkMiddleware("schedule.build"))
    .input(updateMatchupTeamsSchema)
    .mutation(async ({ input }) => {
      try {
        return await updateMatchupTeams(db, input);
      } catch (error) {
        throw mapMatchupMutationError(error);
      }
    }),

  delete: protectedProcedure
    .use(permix.checkMiddleware("schedule.build"))
    .input(deleteMatchupSchema)
    .mutation(async ({ input }) => {
      try {
        return await deleteMatchup(db, input);
      } catch (error) {
        throw mapMatchupMutationError(error);
      }
    }),

  /**
   * Regenerate matchups (delete existing and create new)
   */
  regenerate: protectedProcedure
    .use(permix.checkMiddleware("schedule.build"))
    .input(z.object({ seasonId: z.string() }))
    .mutation(async ({ input }) => {
      try {
        await deleteMatchupsForSeason(db, input.seasonId);
      } catch (error) {
        throw mapMatchupMutationError(error);
      }
      const count = await generateMatchupsForSeason(db, input.seasonId);
      return { generated: count };
    }),

  /**
   * Regenerate schedule placements using existing events
   */
  regenerateSchedule: protectedProcedure
    .use(permix.checkMiddleware("schedule.build"))
    .input(
      z.object({
        seasonId: z.string(),
        presetId: z.string().optional(),
        weights: partialSchedulingWeightsSchema.optional(),
      }),
    )
    .mutation(async ({ input }) => {
      const [events, weights] = await Promise.all([
        getEventsBySeasonId(db, input.seasonId),
        resolveScheduleWeightsForSeason(db, input.seasonId, {
          presetId: input.presetId,
          weights: input.weights,
        }),
      ]);
      try {
        await clearMatchupPlacementsForSeason(db, input.seasonId);
        return await autoScheduleMatchups(
          db,
          input.seasonId,
          events.map((event) => event.id),
          weights,
        );
      } catch (error) {
        throw mapMatchupMutationError(error);
      }
    }),

  /**
   * Save the entire schedule (events + matchup placements)
   */
  saveSchedule: protectedProcedure
    .use(permix.checkMiddleware("schedule.build"))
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
      try {
        await saveSchedule(db, input);
      } catch (error) {
        if (error instanceof ScoredMatchupMovedError) {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: error.message });
        }
        throw error;
      }
      return { success: true };
    }),

  /**
   * Generate schedule: create events from dates and auto-schedule matchups
   * This will:
   * 1. Generate matchups if they don't exist
   * 2. Create events from the selected dates
   * 3. Auto-schedule matchups across events and courts
   */
  generateSchedule: protectedProcedure
    .use(permix.checkMiddleware("schedule.build"))
    .input(
      z.object({
        seasonId: z.string(),
        dates: z
          .array(z.string().min(1, "Date cannot be empty"))
          .min(1, "At least one date is required"),
        defaultStartTime: z.string().optional(),
        gamesPerEvening: z.number().int().positive().optional(),
        presetId: z.string().optional(),
        weights: partialSchedulingWeightsSchema.optional(),
      }),
    )
    .mutation(async ({ input }) => {
      const { seasonId } = input;
      // Checked up front: the steps below delete every event before rescheduling.
      try {
        await assertSeasonHasNoScores(db, seasonId);
      } catch (error) {
        throw mapMatchupMutationError(error);
      }
      // Normalize: trim, filter empty, dedupe
      const dates = [...new Set(input.dates.map((d) => d.trim()).filter(Boolean))];
      if (dates.length === 0) {
        throw new Error("At least one valid date is required");
      }

      const weights = await resolveScheduleWeightsForSeason(db, seasonId, {
        presetId: input.presetId,
        weights: input.weights,
      });

      if (input.presetId) {
        try {
          await setActiveSchedulePreset(db, seasonId, input.presetId);
        } catch {
          // Generate can run before schedule config exists.
        }
      }

      // Generate matchups if they don't exist
      const hasMatchups = await hasMatchupsForSeason(db, seasonId);
      if (!hasMatchups) {
        await generateMatchupsForSeason(db, seasonId);
      }

      // Replace existing schedule: delete all events for this season so matchups become unscheduled
      const existingEvents = await getEventsBySeasonId(db, seasonId);
      for (const event of existingEvents) {
        await deleteEvent(db, event.id);
      }

      // Create events from dates using weekday/Saturday start times
      const eventIds: string[] = [];
      for (const date of dates) {
        const template = getScheduleTemplateForDate(date);
        const event = await createEvent(db, {
          seasonId,
          name: format(new Date(`${date}T12:00:00`), "MMM d, yyyy"),
          date: combineDateAndTime(date, template.startTime),
        });
        eventIds.push(event.id);
      }

      // Auto-schedule matchups across events
      const scheduleResult = await autoScheduleMatchups(db, seasonId, eventIds, weights);

      return {
        success: true,
        eventsCreated: eventIds.length,
        eventIds,
        scheduledCount: scheduleResult.scheduledCount,
        unscheduledCount: scheduleResult.unscheduledCount,
      };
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
      }),
    )
    .mutation(async ({ input }) => {
      await saveSetScore(db, input);
      return { success: true };
    }),

  saveScorecard: protectedProcedure
    .use(permix.checkMiddleware("score.update"))
    .input(
      z.object({
        seasonId: z.string(),
        matchupId: z.string(),
        bestOf: z.number().int().positive(),
        sets: z
          .array(
            z.object({
              set: z.number().int().positive(),
              teamAScore: z.number().int().min(0),
              teamBScore: z.number().int().min(0),
            }),
          )
          .superRefine((sets, ctx) => {
            const seen = new Set<number>();
            for (const setRow of sets) {
              if (seen.has(setRow.set)) {
                ctx.addIssue({
                  code: "custom",
                  message: "Duplicate set number",
                });
              }
              seen.add(setRow.set);
            }
          }),
      }),
    )
    .mutation(async ({ input }) => {
      await saveMatchupScorecard(db, input);
      return { success: true };
    }),
} satisfies TRPCRouterRecord;
