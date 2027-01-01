import { desc, eq } from "drizzle-orm";
import { v4 as uuidv4 } from "uuid";
import { z } from "zod";
import type { Database } from "~/lib/db";
import {
  assertSeasonHasNoScores,
  commitSchedule,
  getEventsBySeasonId,
  getOrPlanSeasonMatchups,
  loadSolveScheduleContext,
  planEventsForDates,
  type PlannedMatchup,
  type PlannedScheduleEvent,
} from "~/lib/db/queries/schedule";
import {
  getActiveSchedulePreset,
  getSchedulePresetById,
  resolveScheduleWeightsForSeason,
} from "~/lib/db/queries/schedule-preset";
import * as schema from "~/lib/db/schema";
import {
  solveSchedule,
  type SchedulingMetrics,
  type SolveScheduleInput,
  type SolverEffort,
} from "~/lib/scheduling/solver";
import {
  parseScheduleDraftMetrics,
  parseScheduleDraftPlacements,
  parseSchedulePresetWeights,
  resolveSchedulingWeights,
  scheduleDraftPlacementSchema,
  type SchedulingWeights,
} from "~/validators/scheduling.validators";

/**
 * What a draft stores in `placementsJson`. Candidates never touch the live schedule, so
 * game nights and matchups that only exist in the draft travel with it until it is applied.
 * Drafts from before this format store just the placements array.
 */
const scheduleDraftPlanSchema = z.object({
  /** Replacement game nights, or null to keep the season's saved ones. */
  events: z
    .array(z.object({ id: z.string(), name: z.string(), date: z.string() }))
    .nullable(),
  /** Matchups to create because the season had none. */
  newMatchups: z.array(
    z.object({ id: z.string(), teamAId: z.string(), teamBId: z.string() }),
  ),
  /** The teams and groups `newMatchups` was built from. */
  roster: z
    .array(
      z.object({
        teamId: z.string(),
        categoryId: z.string().nullable(),
        groupId: z.string().nullable(),
      }),
    )
    .optional(),
  placements: z.array(scheduleDraftPlacementSchema),
});

type ScheduleDraftPlan = z.infer<typeof scheduleDraftPlanSchema>;

type RosterEntry = NonNullable<ScheduleDraftPlan["roster"]>[number];

async function getSeasonRoster(db: Database, seasonId: string): Promise<RosterEntry[]> {
  return await db
    .select({
      teamId: schema.seasonTeam.teamId,
      categoryId: schema.seasonTeam.categoryId,
      groupId: schema.seasonTeam.groupId,
    })
    .from(schema.seasonTeam)
    .where(eq(schema.seasonTeam.seasonId, seasonId));
}

function isSameRoster(a: RosterEntry[], b: RosterEntry[]) {
  const bByTeamId = new Map(b.map((entry) => [entry.teamId, entry]));
  return (
    a.length === b.length &&
    a.every((entry) => {
      const other = bByTeamId.get(entry.teamId);
      return other?.categoryId === entry.categoryId && other.groupId === entry.groupId;
    })
  );
}

function parseScheduleDraftPlan(placementsJson: string): ScheduleDraftPlan {
  if (placementsJson.trimStart().startsWith("[")) {
    return {
      events: null,
      newMatchups: [],
      placements: parseScheduleDraftPlacements(placementsJson),
    };
  }

  try {
    return scheduleDraftPlanSchema.parse(JSON.parse(placementsJson));
  } catch {
    throw new Error("Invalid schedule draft placements");
  }
}

const EMPTY_METRICS: SchedulingMetrics = {
  qualityScore: 0,
  totalCategoryDeviation: 0,
  courtCategorySwitches: 0,
  hardConflictCount: 0,
  categoryCountsByEventId: {},
  gamesPerEventSpread: 0,
  farAwayTwoGamesHitRate: 0,
  unscheduledCount: 0,
  scheduledCount: 0,
};

export const getScheduleDrafts = async (db: Database, seasonId: string) => {
  return await db
    .select()
    .from(schema.scheduleDraft)
    .where(eq(schema.scheduleDraft.seasonId, seasonId))
    .orderBy(desc(schema.scheduleDraft.createdAt));
};

export const getScheduleDraftById = async (db: Database, id: string) => {
  const [draft] = await db
    .select()
    .from(schema.scheduleDraft)
    .where(eq(schema.scheduleDraft.id, id));
  return draft;
};

export const deleteScheduleDraft = async (db: Database, id: string) => {
  const [draft] = await db
    .delete(schema.scheduleDraft)
    .where(eq(schema.scheduleDraft.id, id))
    .returning();
  return draft;
};

export const clearScheduleDrafts = async (db: Database, seasonId: string) => {
  const deleted = await db
    .delete(schema.scheduleDraft)
    .where(eq(schema.scheduleDraft.seasonId, seasonId))
    .returning({ id: schema.scheduleDraft.id });
  return { deletedCount: deleted.length };
};

export function toScheduleDraftView<
  T extends {
    weightsJson: string;
    placementsJson: string;
    metricsJson: string;
  },
>(draft: T) {
  const { events, placements } = parseScheduleDraftPlan(draft.placementsJson);
  return {
    ...draft,
    weights: parseSchedulePresetWeights(draft.weightsJson),
    events,
    placements,
    metrics: parseScheduleDraftMetrics(draft.metricsJson),
  };
}

export type GenerateScheduleCandidatesParams = {
  seasonId: string;
  count?: number;
  presetIds?: string[];
  weights?: Partial<SchedulingWeights>;
  dates?: string[];
  defaultStartTime?: string;
  gamesPerEvening?: number;
  effort?: SolverEffort;
};

/**
 * Solve candidate schedules in memory and store them as drafts. Only the draft table is
 * written; the live schedule changes when a draft is applied.
 */
export async function generateScheduleCandidates(
  db: Database,
  params: GenerateScheduleCandidatesParams,
) {
  const seasonId = params.seasonId;
  await assertSeasonHasNoScores(db, seasonId);
  const count = Math.min(8, Math.max(1, params.count ?? 3));
  const plannedEvents: PlannedScheduleEvent[] = planEventsForDates(params.dates ?? []);
  const events =
    plannedEvents.length > 0 ? plannedEvents : await getEventsBySeasonId(db, seasonId);
  if (events.length === 0) {
    throw new Error(
      "No schedule events found. Provide dates or create events for this season first.",
    );
  }

  // Read before planning: a change in between then makes the draft stale, not wrong.
  const roster = await getSeasonRoster(db, seasonId);
  const { matchups, newMatchups } = await getOrPlanSeasonMatchups(db, seasonId);
  const presetIds = params.presetIds?.filter(Boolean) ?? [];

  type CandidatePreset = { name: string; weights: SchedulingWeights };
  let cyclingPresets: CandidatePreset[] | null = null;
  let sharedWeights: SchedulingWeights | null = null;
  let sharedPresetName = "Defaults";

  if (presetIds.length > 0) {
    cyclingPresets = [];
    for (const presetId of presetIds) {
      const preset = await getSchedulePresetById(db, presetId);
      if (!preset || preset.seasonId !== seasonId) {
        throw new Error("Schedule preset not found for this season");
      }
      cyclingPresets.push({
        name: preset.name,
        weights: resolveSchedulingWeights({
          ...parseSchedulePresetWeights(preset.weightsJson),
          ...params.weights,
        }),
      });
    }
  } else {
    sharedWeights = await resolveScheduleWeightsForSeason(db, seasonId, {
      weights: params.weights,
    });
    if (params.weights) {
      sharedPresetName = "Custom";
    } else {
      const activePreset = await getActiveSchedulePreset(db, seasonId);
      sharedPresetName = activePreset?.name ?? "Defaults";
    }
  }

  const seedBase = Math.floor(Math.random() * 1e9);
  const contextByWeights = new Map<string, SolveScheduleInput | null>();
  const createdAt = Date.now();
  const drafts: (typeof schema.scheduleDraft.$inferInsert)[] = [];

  for (let i = 0; i < count; i++) {
    const preset = cyclingPresets?.[i % cyclingPresets.length];
    const weights = preset?.weights ?? sharedWeights;
    if (!weights) {
      throw new Error("Could not resolve scheduling weights");
    }
    const presetName = preset?.name ?? sharedPresetName;
    const weightsKey = JSON.stringify(weights);

    if (!contextByWeights.has(weightsKey)) {
      contextByWeights.set(
        weightsKey,
        await loadSolveScheduleContext(db, seasonId, { matchups, events }, weights),
      );
    }

    const input = contextByWeights.get(weightsKey) ?? null;
    const seed = (seedBase ^ (i * 10007)) >>> 0;
    const result = input
      ? solveSchedule({
          ...input,
          weights,
          seed,
          effort: params.effort ?? "medium",
        })
      : {
          placements: [],
          metrics: EMPTY_METRICS,
          unscheduledMatchupIds: [],
        };

    const plan: ScheduleDraftPlan = {
      events: plannedEvents.length > 0 ? plannedEvents : null,
      newMatchups,
      roster: newMatchups.length > 0 ? roster : undefined,
      placements: result.placements,
    };

    drafts.push({
      id: uuidv4(),
      seasonId,
      name: `Candidate ${i + 1}`,
      presetName,
      weightsJson: JSON.stringify(weights),
      seed,
      placementsJson: JSON.stringify(plan),
      metricsJson: JSON.stringify(result.metrics),
      unscheduledCount: result.unscheduledMatchupIds.length,
      // Distinct timestamps keep the newest-first listing stable.
      createdAt: new Date(createdAt + i),
    });
  }

  // Previous candidates are only replaced once every new one is ready.
  const [, inserted] = await db.batch([
    db.delete(schema.scheduleDraft).where(eq(schema.scheduleDraft.seasonId, seasonId)),
    db.insert(schema.scheduleDraft).values(drafts).returning(),
  ]);

  return inserted.map(toScheduleDraftView);
}

export class StaleScheduleDraftError extends Error {
  constructor() {
    super(
      "This candidate is out of date because the season's teams, groups, matchups or game nights changed. Generate new candidates and try again.",
    );
    this.name = "StaleScheduleDraftError";
  }
}

/** Make a draft the live schedule, replacing it in one atomic batch. */
export async function applyScheduleDraft(db: Database, draftId: string) {
  const draft = await getScheduleDraftById(db, draftId);
  if (!draft) {
    throw new Error("Schedule draft not found");
  }
  const { seasonId } = draft;
  await assertSeasonHasNoScores(db, seasonId);

  const plan = parseScheduleDraftPlan(draft.placementsJson);
  const metrics = parseScheduleDraftMetrics(draft.metricsJson);

  const [savedMatchups, savedEvents] = await Promise.all([
    db
      .select({
        id: schema.matchup.id,
        teamAId: schema.matchup.teamAId,
        teamBId: schema.matchup.teamBId,
      })
      .from(schema.matchup)
      .where(eq(schema.matchup.seasonId, seasonId)),
    getEventsBySeasonId(db, seasonId),
  ]);
  // Another candidate from the same run may already have created the new matchups.
  const newMatchups: PlannedMatchup[] =
    savedMatchups.length === 0 ? plan.newMatchups : [];
  const matchups = savedMatchups.length === 0 ? newMatchups : savedMatchups;

  if (newMatchups.length > 0) {
    const roster = await getSeasonRoster(db, seasonId);
    // Drafts from before rosters were recorded can't be checked, so they count as stale.
    if (!plan.roster || !isSameRoster(plan.roster, roster)) {
      throw new StaleScheduleDraftError();
    }
  }

  const matchupById = new Map(matchups.map((matchup) => [matchup.id, matchup]));
  const eventIds = new Set((plan.events ?? savedEvents).map((event) => event.id));
  const isStale = plan.placements.some((placement) => {
    const matchup = matchupById.get(placement.id);
    return (
      !matchup ||
      matchup.teamAId !== placement.teamAId ||
      matchup.teamBId !== placement.teamBId ||
      !eventIds.has(placement.eventId)
    );
  });
  if (isStale) throw new StaleScheduleDraftError();

  await commitSchedule(db, {
    seasonId,
    newMatchups,
    events: plan.events ?? undefined,
    placements: plan.placements,
  });

  return {
    scheduledCount: plan.placements.length,
    unscheduledCount: matchups.length - plan.placements.length,
    seasonId,
    metrics,
  };
}
