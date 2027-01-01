import type { TRPCRouterRecord } from "@trpc/server";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { db } from "~/lib/db";
import { getScheduleConfig } from "~/lib/db/queries/schedule";
import {
  createSchedulePreset,
  deleteSchedulePreset,
  getSchedulePresets,
  setActiveSchedulePreset,
} from "~/lib/db/queries/schedule-preset";
import { permix, protectedProcedure } from "~/trpc/init";
import {
  DEFAULT_SCHEDULING_WEIGHTS,
  parseSchedulePresetWeights,
  saveSchedulePresetSchema,
  type SchedulingWeights,
} from "~/validators/scheduling.validators";

function withParsedWeights<T extends { weightsJson: string }>(
  preset: T,
): T & { weights: SchedulingWeights } {
  try {
    return { ...preset, weights: parseSchedulePresetWeights(preset.weightsJson) };
  } catch {
    return { ...preset, weights: DEFAULT_SCHEDULING_WEIGHTS };
  }
}

function mapActivePresetError(error: unknown): never {
  throw new TRPCError({
    code: "BAD_REQUEST",
    message:
      error instanceof Error
        ? error.message
        : "Could not set the active schedule preset.",
  });
}

export const scheduleConfigRouter = {
  /**
   * Get schedule config for a season
   */
  get: protectedProcedure
    .use(permix.checkMiddleware("schedule.build"))
    .input(z.object({ seasonId: z.string() }))
    .query(async ({ input }) => {
      return await getScheduleConfig(db, input.seasonId);
    }),

  listPresets: protectedProcedure
    .use(permix.checkMiddleware("schedule.build"))
    .input(z.object({ seasonId: z.string() }))
    .query(async ({ input }) => {
      const presets = await getSchedulePresets(db, input.seasonId);
      return presets.map(withParsedWeights);
    }),

  savePreset: protectedProcedure
    .use(permix.checkMiddleware("schedule.build"))
    .input(saveSchedulePresetSchema)
    .mutation(async ({ input }) => {
      const preset = await createSchedulePreset(db, {
        seasonId: input.seasonId,
        name: input.name,
        weightsJson: JSON.stringify(input.weights),
      });

      if (input.setActive) {
        try {
          await setActiveSchedulePreset(db, input.seasonId, preset.id);
        } catch (error) {
          mapActivePresetError(error);
        }
      }

      return withParsedWeights(preset);
    }),

  deletePreset: protectedProcedure
    .use(permix.checkMiddleware("schedule.build"))
    .input(z.object({ id: z.string() }))
    .mutation(async ({ input }) => {
      return await deleteSchedulePreset(db, input.id);
    }),
} satisfies TRPCRouterRecord;
