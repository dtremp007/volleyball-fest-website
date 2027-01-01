import { format, startOfDay, subDays } from "date-fns";
import { and, asc, eq, gte, inArray, notInArray, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { alias } from "drizzle-orm/sqlite-core";
import { v4 as uuidv4 } from "uuid";
import type { Database } from "~/lib/db";
import { getCategories } from "~/lib/db/queries/category";
import type { ConstraintValidationContext } from "~/lib/db/queries/schedule-algorithm";
import * as schema from "~/lib/db/schema";
import {
  clampGamesPerTeam,
  resolveStoredGamesPerTeam,
} from "~/lib/schedule/games-per-team";
import { generatePairsForGamesPerTeam } from "~/lib/schedule/round-robin";
import { combineDateAndTime } from "~/lib/schedule/slot-times";
import {
  buildGamesPerEveningByEventId,
  getScheduleTemplateForDate,
  SATURDAY_SCHEDULE_TEMPLATE,
} from "~/lib/schedule/weekday-templates";
import { solveSchedule, type SolveScheduleInput } from "~/lib/scheduling/solver";
import {
  contributionFromFirstTwoSets,
  sortStandingsTeams,
  standingPct,
  type ProcessedStandingsMatch,
} from "~/lib/standings/ranking";
import { normalizeDateOnly } from "~/lib/unavailable-dates";
import {
  resolveSchedulingWeights,
  type SchedulingWeights,
} from "~/validators/scheduling.validators";

function getPlayoffQualifierCount(format: schema.PlayoffFormat | null | undefined) {
  return Number((format ?? "top-4").slice("top-".length));
}

// ============== Schedule Config ==============

export async function getScheduleConfig(db: Database, seasonId: string) {
  const [config] = await db
    .select({
      id: schema.scheduleConfig.id,
      seasonId: schema.scheduleConfig.seasonId,
      defaultStartTime: schema.scheduleConfig.defaultStartTime,
      gamesPerEvening: schema.scheduleConfig.gamesPerEvening,
      activePresetId: schema.scheduleConfig.activePresetId,
    })
    .from(schema.scheduleConfig)
    .where(eq(schema.scheduleConfig.seasonId, seasonId))
    .limit(1);

  return config ?? null;
}

export async function upsertScheduleConfig(
  db: Database,
  params: {
    seasonId: string;
    defaultStartTime: string;
    gamesPerEvening: number;
  },
) {
  const existing = await getScheduleConfig(db, params.seasonId);

  if (existing) {
    await db
      .update(schema.scheduleConfig)
      .set({
        defaultStartTime: params.defaultStartTime,
        gamesPerEvening: params.gamesPerEvening,
      })
      .where(eq(schema.scheduleConfig.id, existing.id));
    return { id: existing.id, ...params };
  } else {
    const id = uuidv4();
    await db.insert(schema.scheduleConfig).values({ id, ...params });
    return { id, ...params };
  }
}

// ============== Events ==============

export async function getEventsBySeasonId(db: Database, seasonId: string) {
  return await db
    .select({
      id: schema.scheduleEvent.id,
      name: schema.scheduleEvent.name,
      date: schema.scheduleEvent.startTime,
      seasonId: schema.scheduleEvent.seasonId,
    })
    .from(schema.scheduleEvent)
    .where(eq(schema.scheduleEvent.seasonId, seasonId))
    .orderBy(asc(schema.scheduleEvent.startTime));
}

export type PlannedScheduleEvent = { id: string; name: string; date: string };

/** Build game nights for dates without saving them. Throws on invalid dates. */
export function planEventsForDates(dates: string[]): PlannedScheduleEvent[] {
  const uniqueDates = [...new Set(dates.map((date) => date.trim()).filter(Boolean))];
  return uniqueDates.map((date) => ({
    id: uuidv4(),
    name: format(new Date(`${date}T12:00:00`), "MMM d, yyyy"),
    date: combineDateAndTime(date, getScheduleTemplateForDate(date).startTime),
  }));
}

// ============== Matchups ==============

export async function getMatchupsBySeasonId(db: Database, seasonId: string) {
  const teamA = alias(schema.seasonTeam, "team_a");
  const teamB = alias(schema.seasonTeam, "team_b");

  const [matchups, pointRows] = await Promise.all([
    db
      .select({
        id: schema.matchup.id,
        teamAId: schema.matchup.teamAId,
        teamBId: schema.matchup.teamBId,
        seasonId: schema.matchup.seasonId,
        eventId: schema.matchup.eventId,
        courtId: schema.matchup.courtId,
        slotIndex: schema.matchup.slotIndex,
        duration: schema.matchup.duration,
        bestOf: schema.matchup.bestOf,
        teamAName: teamA.name,
        teamALogo: teamA.logoUrl,
        teamAUnavailableDates: teamA.unavailableDates,
        teamAIsFarAway: teamA.isFarAway,
        teamBName: teamB.name,
        teamBLogo: teamB.logoUrl,
        teamBUnavailableDates: teamB.unavailableDates,
        teamBIsFarAway: teamB.isFarAway,
        category: schema.category.name,
      })
      .from(schema.matchup)
      .innerJoin(
        teamA,
        and(
          eq(schema.matchup.teamAId, teamA.teamId),
          eq(schema.matchup.seasonId, teamA.seasonId),
        ),
      )
      .leftJoin(
        teamB,
        and(
          eq(schema.matchup.teamBId, teamB.teamId),
          eq(schema.matchup.seasonId, teamB.seasonId),
        ),
      )
      .leftJoin(schema.category, eq(teamB.categoryId, schema.category.id))
      .leftJoin(schema.scheduleEvent, eq(schema.matchup.eventId, schema.scheduleEvent.id))
      .where(eq(schema.matchup.seasonId, seasonId))
      .orderBy(
        sql`(${schema.scheduleEvent.startTime} IS NULL) ASC`,
        asc(schema.scheduleEvent.startTime),
        sql`(${schema.matchup.slotIndex} IS NULL) ASC`,
        asc(schema.matchup.slotIndex),
      ),
    db
      .select({
        matchupId: schema.points.matchupId,
        teamId: schema.points.teamId,
        set: schema.points.set,
        score: schema.points.points,
      })
      .from(schema.points)
      .where(eq(schema.points.seasonId, seasonId)),
  ]);

  const pointRowsByMatchup = pointRows.reduce((acc, row) => {
    const existing = acc.get(row.matchupId) ?? [];
    existing.push(row);
    acc.set(row.matchupId, existing);
    return acc;
  }, new Map<string, typeof pointRows>());

  return matchups.map((m) => {
    // Team B details are only reported when its season entry has a category.
    const hasTeamB = m.category !== null;
    const matchupPointRows = pointRowsByMatchup.get(m.id) ?? [];
    const bySet = new Map<
      number,
      { teamAScore: number | null; teamBScore: number | null }
    >();

    for (const row of matchupPointRows) {
      const setScore = bySet.get(row.set) ?? { teamAScore: null, teamBScore: null };
      if (row.teamId === m.teamAId) {
        setScore.teamAScore = row.score;
      }
      if (row.teamId === m.teamBId) {
        setScore.teamBScore = row.score;
      }
      bySet.set(row.set, setScore);
    }

    const sets = Array.from(bySet.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([set, score]) => ({
        set,
        teamAScore: score.teamAScore,
        teamBScore: score.teamBScore,
      }));

    const teamASetsWon = sets.reduce((acc, score) => {
      if (score.teamAScore === null || score.teamBScore === null) return acc;
      return score.teamAScore > score.teamBScore ? acc + 1 : acc;
    }, 0);
    const teamBSetsWon = sets.reduce((acc, score) => {
      if (score.teamAScore === null || score.teamBScore === null) return acc;
      return score.teamBScore > score.teamAScore ? acc + 1 : acc;
    }, 0);

    return {
      id: m.id,
      teamA: {
        id: m.teamAId,
        name: m.teamAName,
        logoUrl: m.teamALogo,
        unavailableDates: m.teamAUnavailableDates,
        isFarAway: Boolean(m.teamAIsFarAway),
      },
      teamB: {
        id: m.teamBId,
        name: (hasTeamB ? m.teamBName : null) ?? "",
        logoUrl: (hasTeamB ? m.teamBLogo : null) ?? "",
        unavailableDates: (hasTeamB ? m.teamBUnavailableDates : null) ?? "",
        isFarAway: hasTeamB && Boolean(m.teamBIsFarAway),
      },
      category: m.category ?? "",
      seasonId: m.seasonId,
      eventId: m.eventId,
      courtId: m.courtId,
      slotIndex: m.slotIndex,
      duration: m.duration,
      bestOf: m.bestOf,
      sets,
      teamASetsWon,
      teamBSetsWon,
      hasScores: sets.some(
        (score) => score.teamAScore !== null && score.teamBScore !== null,
      ),
    };
  });
}

export async function saveMatchupScorecard(
  db: Database,
  params: {
    seasonId: string;
    matchupId: string;
    bestOf: number;
    sets: Array<{
      set: number;
      teamAScore: number;
      teamBScore: number;
    }>;
  },
) {
  const [matchupRow] = await db
    .select({
      id: schema.matchup.id,
      seasonId: schema.matchup.seasonId,
      teamAId: schema.matchup.teamAId,
      teamBId: schema.matchup.teamBId,
    })
    .from(schema.matchup)
    .where(eq(schema.matchup.id, params.matchupId))
    .limit(1);

  if (!matchupRow || matchupRow.seasonId !== params.seasonId) {
    throw new Error("Matchup not found");
  }

  await db
    .update(schema.matchup)
    .set({ bestOf: params.bestOf })
    .where(eq(schema.matchup.id, params.matchupId));

  await db.delete(schema.points).where(eq(schema.points.matchupId, params.matchupId));

  if (params.sets.length === 0) {
    return;
  }

  const rows = params.sets.flatMap((setScore) => [
    {
      matchupId: params.matchupId,
      seasonId: params.seasonId,
      teamId: matchupRow.teamAId,
      set: setScore.set,
      points: setScore.teamAScore,
    },
    {
      matchupId: params.matchupId,
      seasonId: params.seasonId,
      teamId: matchupRow.teamBId,
      set: setScore.set,
      points: setScore.teamBScore,
    },
  ]);

  await db.insert(schema.points).values(rows);
}

export async function saveSetScore(
  db: Database,
  params: {
    seasonId: string;
    matchupId: string;
    teamId: string;
    set: number;
    /** `null` clears the score. */
    points: number | null;
  },
) {
  const [matchupRow] = await db
    .select({
      id: schema.matchup.id,
      seasonId: schema.matchup.seasonId,
      teamAId: schema.matchup.teamAId,
      teamBId: schema.matchup.teamBId,
    })
    .from(schema.matchup)
    .where(eq(schema.matchup.id, params.matchupId))
    .limit(1);

  if (!matchupRow || matchupRow.seasonId !== params.seasonId) {
    throw new MatchupNotFoundError();
  }

  if (params.teamId !== matchupRow.teamAId && params.teamId !== matchupRow.teamBId) {
    throw new InvalidMatchupTeamError();
  }

  if (params.points === null) {
    await db
      .delete(schema.points)
      .where(
        and(
          eq(schema.points.matchupId, params.matchupId),
          eq(schema.points.teamId, params.teamId),
          eq(schema.points.set, params.set),
        ),
      );
    return;
  }

  await db
    .insert(schema.points)
    .values({
      matchupId: params.matchupId,
      seasonId: params.seasonId,
      teamId: params.teamId,
      set: params.set,
      points: params.points,
    })
    .onConflictDoUpdate({
      target: [schema.points.matchupId, schema.points.teamId, schema.points.set],
      set: { points: params.points },
    });
}

export type PlannedMatchup = { id: string; teamAId: string; teamBId: string };

/** Build a season's round-robin matchups without saving them. */
async function buildMatchupsForSeason(
  db: Database,
  seasonId: string,
): Promise<PlannedMatchup[]> {
  // Get all teams for this season with their group assignments
  const teams = await db
    .select({
      id: schema.seasonTeam.teamId,
      name: schema.seasonTeam.name,
      logoUrl: schema.seasonTeam.logoUrl,
      categoryId: schema.seasonTeam.categoryId,
      category: schema.category.name,
      meetingsPerPair: schema.category.meetingsPerPair,
      groupId: schema.seasonTeam.groupId,
      gamesPerTeam: schema.group.gamesPerTeam,
    })
    .from(schema.seasonTeam)
    .innerJoin(schema.category, eq(schema.seasonTeam.categoryId, schema.category.id))
    .leftJoin(schema.group, eq(schema.seasonTeam.groupId, schema.group.id))
    .where(eq(schema.seasonTeam.seasonId, seasonId));

  // Group teams by category and then by group
  // Teams without a group are grouped together per category
  const teamsByCategoryAndGroup = teams.reduce(
    (acc, team) => {
      if (!acc[team.category]) {
        acc[team.category] = {};
      }
      const groupKey = team.groupId ?? "__ungrouped__";
      if (!acc[team.category][groupKey]) {
        acc[team.category][groupKey] = [];
      }
      acc[team.category][groupKey].push(team);
      return acc;
    },
    {} as Record<string, Record<string, typeof teams>>,
  );

  // Generate k-regular matchups for each category-group combination
  const plannedMatchups: PlannedMatchup[] = [];

  for (const categoryGroups of Object.values(teamsByCategoryAndGroup)) {
    for (const groupTeams of Object.values(categoryGroups)) {
      // Only generate matchups if there are at least 2 teams in the group
      if (groupTeams.length < 2) continue;

      const gamesPerTeam = resolveStoredGamesPerTeam(
        groupTeams.length,
        groupTeams[0]?.gamesPerTeam,
        groupTeams[0]?.meetingsPerPair ?? 1,
      );
      for (const pair of generatePairsForGamesPerTeam(
        groupTeams.map((team) => team.id),
        gamesPerTeam,
      )) {
        plannedMatchups.push({
          id: uuidv4(),
          teamAId: pair.teamAId,
          teamBId: pair.teamBId,
        });
      }
    }
  }

  return plannedMatchups;
}

export async function generateMatchupsForSeason(db: Database, seasonId: string) {
  const planned = await buildMatchupsForSeason(db, seasonId);
  if (planned.length > 0) {
    await db
      .insert(schema.matchup)
      .values(planned.map((matchup) => ({ ...matchup, seasonId })));
  }
  return planned.length;
}

/**
 * The season's saved matchups, or freshly planned (unsaved) ones when it has none.
 * `newMatchups` is what a commit still has to insert.
 */
export async function getOrPlanSeasonMatchups(db: Database, seasonId: string) {
  const saved: PlannedMatchup[] = await db
    .select({
      id: schema.matchup.id,
      teamAId: schema.matchup.teamAId,
      teamBId: schema.matchup.teamBId,
    })
    .from(schema.matchup)
    .where(eq(schema.matchup.seasonId, seasonId));
  if (saved.length > 0) return { matchups: saved, newMatchups: [] };

  const planned = await buildMatchupsForSeason(db, seasonId);
  return { matchups: planned, newMatchups: planned };
}

export async function hasMatchupsForSeason(db: Database, seasonId: string) {
  const result = await db
    .select({ id: schema.matchup.id })
    .from(schema.matchup)
    .where(eq(schema.matchup.seasonId, seasonId))
    .limit(1);

  return result.length > 0;
}

export class SeasonHasScoresError extends Error {
  constructor() {
    super(
      "This season already has games with scores, so it can't be regenerated. Use the schedule builder to adjust it instead.",
    );
    this.name = "SeasonHasScoresError";
  }
}

/**
 * Season-wide regeneration moves or deletes every matchup, so it is only
 * allowed before any game has been scored.
 */
export async function assertSeasonHasNoScores(db: Database, seasonId: string) {
  const [scored] = await db
    .select({ matchupId: schema.points.matchupId })
    .from(schema.points)
    .where(eq(schema.points.seasonId, seasonId))
    .limit(1);
  if (scored) throw new SeasonHasScoresError();
}

/** Replace every matchup in the season in one atomic batch. */
export async function regenerateMatchupsForSeason(db: Database, seasonId: string) {
  await assertSeasonHasNoScores(db, seasonId);
  const planned = await buildMatchupsForSeason(db, seasonId);
  const deleteExisting = db
    .delete(schema.matchup)
    .where(eq(schema.matchup.seasonId, seasonId));

  if (planned.length === 0) {
    await deleteExisting;
  } else {
    await db.batch([
      deleteExisting,
      db
        .insert(schema.matchup)
        .values(planned.map((matchup) => ({ ...matchup, seasonId }))),
    ]);
  }
  return planned.length;
}

async function buildConstraintValidationContext(
  db: Database,
  params: {
    seasonId: string;
    eventDates: Array<{ id: string; date: string }>;
    teamIds: string[];
    weights?: SchedulingWeights;
  },
): Promise<ConstraintValidationContext> {
  const weights = resolveSchedulingWeights(params.weights);
  if (params.teamIds.length === 0) {
    return {
      eventDateById: new Map(params.eventDates.map((event) => [event.id, event.date])),
      teamUnavailableDatesById: new Map(),
      maxGamesPerTeamId: new Map(),
      farAwayTeamIds: new Set(),
    };
  }

  const teamRows = await db
    .select({
      id: schema.seasonTeam.teamId,
      unavailableDates: schema.seasonTeam.unavailableDates,
      isFarAway: schema.seasonTeam.isFarAway,
    })
    .from(schema.seasonTeam)
    .where(
      and(
        eq(schema.seasonTeam.seasonId, params.seasonId),
        inArray(schema.seasonTeam.teamId, params.teamIds),
      ),
    );

  const teamUnavailableDatesById = new Map(
    teamRows.map((row) => [row.id, row.unavailableDates]),
  );
  const maxGamesPerTeamId = new Map(
    teamRows.map((row) => [
      row.id,
      row.isFarAway ? weights.farAwayMaxGamesPerEvent : weights.maxGamesPerEvent,
    ]),
  );
  const farAwayTeamIds = new Set(
    teamRows.filter((row) => row.isFarAway).map((row) => row.id),
  );

  return {
    eventDateById: new Map(params.eventDates.map((event) => [event.id, event.date])),
    teamUnavailableDatesById,
    maxGamesPerTeamId,
    farAwayTeamIds,
  };
}

/**
 * Load constraints around the given matchups and events for the pure solver. Both may
 * be unsaved plans, so nothing has to be written before solving.
 * Returns null when there are no matchups or events.
 */
export async function loadSolveScheduleContext(
  db: Database,
  seasonId: string,
  plan: {
    matchups: PlannedMatchup[];
    events: Array<{ id: string; date: string }>;
  },
  weights?: Partial<SchedulingWeights> | SchedulingWeights,
): Promise<SolveScheduleInput | null> {
  const resolvedWeights = resolveSchedulingWeights(weights);
  const { matchups: seasonMatchups, events } = plan;

  if (seasonMatchups.length === 0 || events.length === 0) {
    return null;
  }

  const orderedEventIds = events
    .slice()
    .sort((a, b) => normalizeDateOnly(a.date).localeCompare(normalizeDateOnly(b.date)))
    .map((event) => event.id);
  const teamIds = Array.from(
    new Set(seasonMatchups.flatMap((matchup) => [matchup.teamAId, matchup.teamBId])),
  );
  const validationContext = await buildConstraintValidationContext(db, {
    seasonId,
    eventDates: events,
    teamIds,
    weights: resolvedWeights,
  });

  const teamRows = await db
    .select({
      id: schema.seasonTeam.teamId,
      categoryId: schema.seasonTeam.categoryId,
    })
    .from(schema.seasonTeam)
    .where(
      and(
        eq(schema.seasonTeam.seasonId, seasonId),
        inArray(schema.seasonTeam.teamId, teamIds),
      ),
    );
  const teamCategoryById = new Map(teamRows.map((row) => [row.id, row.categoryId]));
  const matchups = seasonMatchups.map((matchup) => ({
    id: matchup.id,
    teamAId: matchup.teamAId,
    teamBId: matchup.teamBId,
    categoryId:
      teamCategoryById.get(matchup.teamAId) ??
      teamCategoryById.get(matchup.teamBId) ??
      null,
  }));

  const scheduleConfig = await getScheduleConfig(db, seasonId);
  const categories = await getCategories(db);
  const gamesPerEveningByEventId = buildGamesPerEveningByEventId(events);
  const slotCounts = Object.values(gamesPerEveningByEventId);
  const gamesPerEvening =
    slotCounts.length > 0
      ? Math.max(...slotCounts)
      : (scheduleConfig?.gamesPerEvening ?? SATURDAY_SCHEDULE_TEMPLATE.gamesPerEvening);

  return {
    matchups,
    orderedEventIds,
    orderedCategoryIds: categories.map((category) => category.id),
    gamesPerEvening,
    gamesPerEveningByEventId,
    validationContext,
    weights: resolvedWeights,
  };
}

/**
 * Replace a season's placements in one atomic batch. When `events` is given it also
 * becomes the season's full list of game nights; omit it to keep the saved ones.
 */
export async function commitSchedule(
  db: Database,
  params: {
    seasonId: string;
    newMatchups?: PlannedMatchup[];
    events?: PlannedScheduleEvent[];
    placements: Array<{
      id: string;
      eventId: string;
      courtId: string;
      slotIndex: number;
    }>;
  },
) {
  const { seasonId, newMatchups = [], events, placements } = params;
  // Solving takes seconds, so a score may have come in since the caller's check.
  await assertSeasonHasNoScores(db, seasonId);

  const statements: BatchItem<"sqlite">[] = [];

  if (newMatchups.length > 0) {
    statements.push(
      db
        .insert(schema.matchup)
        .values(newMatchups.map((matchup) => ({ ...matchup, seasonId }))),
    );
  }

  if (events) {
    const eventIds = events.map((event) => event.id);
    statements.push(
      db
        .delete(schema.scheduleEvent)
        .where(
          and(
            eq(schema.scheduleEvent.seasonId, seasonId),
            notInArray(schema.scheduleEvent.id, eventIds),
          ),
        ),
    );
    for (const event of events) {
      const values = { name: event.name, startTime: event.date };
      statements.push(
        db
          .insert(schema.scheduleEvent)
          .values({ id: event.id, seasonId, ...values })
          .onConflictDoUpdate({ target: schema.scheduleEvent.id, set: values }),
      );
    }
  }

  for (const placement of placements) {
    statements.push(
      db
        .update(schema.matchup)
        .set({
          eventId: placement.eventId,
          courtId: placement.courtId,
          slotIndex: placement.slotIndex,
        })
        .where(
          and(eq(schema.matchup.id, placement.id), eq(schema.matchup.seasonId, seasonId)),
        ),
    );
  }

  await db.batch([
    db
      .update(schema.matchup)
      .set({ eventId: null, courtId: null, slotIndex: null })
      .where(eq(schema.matchup.seasonId, seasonId)),
    ...statements,
  ]);
}

/** Re-place the season's matchups across its saved game nights. */
export async function autoScheduleMatchups(
  db: Database,
  seasonId: string,
  weights?: Partial<SchedulingWeights> | SchedulingWeights,
) {
  await assertSeasonHasNoScores(db, seasonId);
  const [events, { matchups, newMatchups }] = await Promise.all([
    getEventsBySeasonId(db, seasonId),
    getOrPlanSeasonMatchups(db, seasonId),
  ]);
  const input = await loadSolveScheduleContext(
    db,
    seasonId,
    { matchups, events },
    weights,
  );
  if (!input) {
    return { scheduledCount: 0, unscheduledCount: matchups.length };
  }

  const result = solveSchedule(input);
  await commitSchedule(db, { seasonId, newMatchups, placements: result.placements });

  return {
    scheduledCount: result.placements.length,
    unscheduledCount: result.unscheduledMatchupIds.length,
    metrics: result.metrics,
  };
}

/**
 * Replace the season's game nights with the given dates and schedule every matchup.
 * The saved schedule is untouched until solving succeeds.
 */
export async function generateScheduleForDates(
  db: Database,
  params: { seasonId: string; dates: string[]; weights?: SchedulingWeights },
) {
  const { seasonId, weights } = params;
  await assertSeasonHasNoScores(db, seasonId);

  const events = planEventsForDates(params.dates);
  if (events.length === 0) {
    throw new Error("At least one valid date is required");
  }

  const { matchups, newMatchups } = await getOrPlanSeasonMatchups(db, seasonId);
  const input = await loadSolveScheduleContext(
    db,
    seasonId,
    { matchups, events },
    weights,
  );
  const result = input ? solveSchedule(input) : null;
  const placements = result?.placements ?? [];

  await commitSchedule(db, { seasonId, newMatchups, events, placements });

  return {
    eventIds: events.map((event) => event.id),
    scheduledCount: placements.length,
    unscheduledCount: result?.unscheduledMatchupIds.length ?? 0,
  };
}

// ============== Bulk Save ==============

type ScheduleData = {
  seasonId: string;
  events: { id: string; name: string; date: string }[];
  matchups: {
    id: string;
    eventId: string | null;
    courtId: string | null;
    slotIndex: number | null;
  }[];
};

export class ScoredMatchupMovedError extends Error {
  constructor() {
    super("Games that already have scores can't be moved to another night.");
    this.name = "ScoredMatchupMovedError";
  }
}

export async function saveSchedule(db: Database, data: ScheduleData) {
  const { seasonId, events, matchups } = data;

  const [existingEvents, existingMatchups] = await Promise.all([
    getEventsBySeasonId(db, seasonId),
    getMatchupsBySeasonId(db, seasonId),
  ]);
  const existingEventIds = new Set(existingEvents.map((e) => e.id));
  const newEventIds = new Set(events.map((e) => e.id));

  // Played games stay on their night; the builder locks them too.
  const nextEventIdByMatchup = new Map(matchups.map((m) => [m.id, m.eventId]));
  for (const existing of existingMatchups) {
    if (!existing.hasScores) continue;
    const eventRemoved = existing.eventId !== null && !newEventIds.has(existing.eventId);
    const movedNight =
      nextEventIdByMatchup.has(existing.id) &&
      nextEventIdByMatchup.get(existing.id) !== existing.eventId;
    if (eventRemoved || movedNight) {
      throw new ScoredMatchupMovedError();
    }
  }

  const statements: BatchItem<"sqlite">[] = [];

  // Delete events that no longer exist, unscheduling their matchups first
  for (const existingEvent of existingEvents) {
    if (!newEventIds.has(existingEvent.id)) {
      statements.push(
        db
          .update(schema.matchup)
          .set({ eventId: null, courtId: null, slotIndex: null })
          .where(eq(schema.matchup.eventId, existingEvent.id)),
        db
          .delete(schema.scheduleEvent)
          .where(eq(schema.scheduleEvent.id, existingEvent.id)),
      );
    }
  }

  // Insert or update events
  for (const event of events) {
    statements.push(
      existingEventIds.has(event.id)
        ? db
            .update(schema.scheduleEvent)
            .set({ name: event.name, startTime: event.date })
            .where(eq(schema.scheduleEvent.id, event.id))
        : db.insert(schema.scheduleEvent).values({
            id: event.id,
            name: event.name,
            startTime: event.date,
            seasonId,
          }),
    );
  }

  // Update matchup scheduling info
  for (const matchup of matchups) {
    statements.push(
      db
        .update(schema.matchup)
        .set({
          eventId: matchup.eventId,
          courtId: matchup.courtId,
          slotIndex: matchup.slotIndex,
        })
        .where(eq(schema.matchup.id, matchup.id)),
    );
  }

  // One atomic batch: a dropped connection can't leave a half-saved schedule.
  const [first, ...rest] = statements;
  if (first) await db.batch([first, ...rest]);
}

// ============== Configure Groups & Generate Matchups ==============

export class CategoryHasScoresError extends Error {
  constructor() {
    super(
      "Cannot regenerate matchups for this category because some games already have scores.",
    );
    this.name = "CategoryHasScoresError";
  }
}

export type CategoryGroupConfig = {
  name: string;
  teamIds: string[];
  gamesPerTeam: number;
};

async function getMatchupIdsForSeasonCategory(
  db: Database,
  seasonId: string,
  categoryId: string,
) {
  const rows = await db
    .select({ id: schema.matchup.id })
    .from(schema.matchup)
    .innerJoin(
      schema.seasonTeam,
      and(
        eq(schema.matchup.teamAId, schema.seasonTeam.teamId),
        eq(schema.matchup.seasonId, schema.seasonTeam.seasonId),
      ),
    )
    .where(
      and(
        eq(schema.matchup.seasonId, seasonId),
        eq(schema.seasonTeam.categoryId, categoryId),
      ),
    );
  return rows.map((row) => row.id);
}

/**
 * Configure groups and generate matchups for a single category.
 * 1. Blocks if this category already has scored matchups
 * 2. Deletes existing matchups and groups for this category only
 * 3. Creates new groups with team assignments and gamesPerTeam
 * 4. Generates a k-regular pairing per group
 */
export async function configureCategoryGroupsAndGenerateMatchups(
  db: Database,
  params: {
    seasonId: string;
    categoryId: string;
    groups: CategoryGroupConfig[];
  },
) {
  const { seasonId, categoryId, groups } = params;

  const categoryTeams = await db
    .select({ teamId: schema.seasonTeam.teamId })
    .from(schema.seasonTeam)
    .where(
      and(
        eq(schema.seasonTeam.seasonId, seasonId),
        eq(schema.seasonTeam.categoryId, categoryId),
      ),
    );
  const categoryTeamIds = new Set(categoryTeams.map((team) => team.teamId));
  const assignedTeamIds = new Set<string>();

  for (const groupConfig of groups) {
    for (const teamId of groupConfig.teamIds) {
      if (!categoryTeamIds.has(teamId)) {
        throw new Error("Teams must belong to this category in the current season.");
      }
      if (assignedTeamIds.has(teamId)) {
        throw new Error("A team cannot be assigned to more than one group.");
      }
      assignedTeamIds.add(teamId);
    }
  }

  const existingMatchupIds = await getMatchupIdsForSeasonCategory(
    db,
    seasonId,
    categoryId,
  );
  if (existingMatchupIds.length > 0) {
    const scored = await db
      .select({ matchupId: schema.points.matchupId })
      .from(schema.points)
      .where(inArray(schema.points.matchupId, existingMatchupIds))
      .limit(1);
    if (scored.length > 0) {
      throw new CategoryHasScoresError();
    }
  }

  const statements: BatchItem<"sqlite">[] = [
    db
      .delete(schema.group)
      .where(
        and(eq(schema.group.seasonId, seasonId), eq(schema.group.categoryId, categoryId)),
      ),
  ];
  if (existingMatchupIds.length > 0) {
    statements.push(
      db.delete(schema.matchup).where(inArray(schema.matchup.id, existingMatchupIds)),
    );
  }

  const matchupsToInsert: Array<{
    id: string;
    teamAId: string;
    teamBId: string;
    seasonId: string;
  }> = [];

  for (const groupConfig of groups) {
    const gamesPerTeam = clampGamesPerTeam(
      groupConfig.teamIds.length,
      groupConfig.gamesPerTeam,
    );
    const groupId = uuidv4();
    statements.push(
      db.insert(schema.group).values({
        id: groupId,
        name: groupConfig.name,
        seasonId,
        categoryId,
        gamesPerTeam,
      }),
    );

    if (groupConfig.teamIds.length > 0) {
      statements.push(
        db
          .update(schema.seasonTeam)
          .set({ groupId })
          .where(
            and(
              eq(schema.seasonTeam.seasonId, seasonId),
              inArray(schema.seasonTeam.teamId, groupConfig.teamIds),
            ),
          ),
      );
    }

    if (groupConfig.teamIds.length >= 2) {
      for (const pair of generatePairsForGamesPerTeam(
        groupConfig.teamIds,
        gamesPerTeam,
      )) {
        matchupsToInsert.push({
          id: uuidv4(),
          teamAId: pair.teamAId,
          teamBId: pair.teamBId,
          seasonId,
        });
      }
    }
  }

  if (matchupsToInsert.length > 0) {
    statements.push(db.insert(schema.matchup).values(matchupsToInsert));
  }

  // One atomic batch: a failure can't leave the category without groups or matchups.
  await db.batch([
    db
      .update(schema.seasonTeam)
      .set({ groupId: null })
      .where(
        and(
          eq(schema.seasonTeam.seasonId, seasonId),
          eq(schema.seasonTeam.categoryId, categoryId),
        ),
      ),
    ...statements,
  ]);

  return { matchupsGenerated: matchupsToInsert.length };
}

export class MatchupHasScoresError extends Error {
  constructor() {
    super("Cannot change teams on a matchup that already has scores.");
    this.name = "MatchupHasScoresError";
  }
}

export class MatchupNotFoundError extends Error {
  constructor(message = "Matchup not found.") {
    super(message);
    this.name = "MatchupNotFoundError";
  }
}

/** A score was sent for a team that doesn't play in the matchup. */
export class InvalidMatchupTeamError extends Error {
  constructor() {
    super("This team is not playing in this matchup.");
    this.name = "InvalidMatchupTeamError";
  }
}

async function assertTeamsInSeasonCategory(
  db: Database,
  seasonId: string,
  categoryId: string,
  teamAId: string,
  teamBId: string,
) {
  if (teamAId === teamBId) {
    throw new Error("A matchup needs two different teams.");
  }

  const rows = await db
    .select({
      teamId: schema.seasonTeam.teamId,
      categoryId: schema.seasonTeam.categoryId,
    })
    .from(schema.seasonTeam)
    .where(
      and(
        eq(schema.seasonTeam.seasonId, seasonId),
        inArray(schema.seasonTeam.teamId, [teamAId, teamBId]),
      ),
    );

  if (rows.length !== 2) {
    throw new Error("Both teams must be registered in this season.");
  }
  if (rows.some((row) => row.categoryId !== categoryId)) {
    throw new Error("Both teams must belong to this category in the current season.");
  }
}

export async function createMatchup(
  db: Database,
  params: {
    seasonId: string;
    categoryId: string;
    teamAId: string;
    teamBId: string;
  },
) {
  await assertTeamsInSeasonCategory(
    db,
    params.seasonId,
    params.categoryId,
    params.teamAId,
    params.teamBId,
  );

  const id = uuidv4();
  await db.insert(schema.matchup).values({
    id,
    teamAId: params.teamAId,
    teamBId: params.teamBId,
    seasonId: params.seasonId,
  });
  return { id };
}

export async function updateMatchupTeams(
  db: Database,
  params: {
    matchupId: string;
    seasonId: string;
    categoryId: string;
    teamAId: string;
    teamBId: string;
  },
) {
  await assertTeamsInSeasonCategory(
    db,
    params.seasonId,
    params.categoryId,
    params.teamAId,
    params.teamBId,
  );

  const categoryMatchupIds = await getMatchupIdsForSeasonCategory(
    db,
    params.seasonId,
    params.categoryId,
  );
  if (!categoryMatchupIds.includes(params.matchupId)) {
    throw new MatchupNotFoundError();
  }

  const scored = await db
    .select({ matchupId: schema.points.matchupId })
    .from(schema.points)
    .where(eq(schema.points.matchupId, params.matchupId))
    .limit(1);
  if (scored.length > 0) {
    throw new MatchupHasScoresError();
  }

  await db
    .update(schema.matchup)
    .set({ teamAId: params.teamAId, teamBId: params.teamBId })
    .where(eq(schema.matchup.id, params.matchupId));

  return { id: params.matchupId };
}

export async function deleteMatchup(
  db: Database,
  params: {
    matchupId: string;
    seasonId: string;
    categoryId: string;
  },
) {
  const categoryMatchupIds = await getMatchupIdsForSeasonCategory(
    db,
    params.seasonId,
    params.categoryId,
  );
  if (!categoryMatchupIds.includes(params.matchupId)) {
    throw new MatchupNotFoundError();
  }

  await db.delete(schema.matchup).where(eq(schema.matchup.id, params.matchupId));
  return { id: params.matchupId };
}

// ============== Standings ==============

export type TeamStanding = {
  teamId: string;
  teamName: string;
  teamLogoUrl: string;
  category: string;
  rank: number;
  matchesPlayed: number;
  wins: number;
  losses: number;
  ties: number;
  pct: number;
  pointsFor: number;
  pointsAgainst: number;
  pointDifferential: number;
  standingsPoints: number;
};

export type StandingsSection = {
  groupName: string | null;
  teams: TeamStanding[];
};

export type CategoryStandings = {
  category: string;
  playoffFormat: schema.PlayoffFormat;
  playoffQualifierCount: number;
  sections: StandingsSection[];
};

export async function getStandingsBySeasonId(
  db: Database,
  seasonId: string,
): Promise<CategoryStandings[]> {
  const [matchups, teamGroupRows, playoffConfigRows] = await Promise.all([
    getMatchupsBySeasonId(db, seasonId),
    db
      .select({
        teamId: schema.seasonTeam.teamId,
        groupId: schema.seasonTeam.groupId,
        groupName: schema.group.name,
      })
      .from(schema.seasonTeam)
      .leftJoin(schema.group, eq(schema.seasonTeam.groupId, schema.group.id))
      .where(eq(schema.seasonTeam.seasonId, seasonId)),
    db
      .select({
        categoryName: schema.category.name,
        format: schema.category.playoffFormat,
      })
      .from(schema.category),
  ]);

  const playoffConfigByCategory = new Map<
    string,
    { format: schema.PlayoffFormat; qualifierCount: number }
  >();
  for (const row of playoffConfigRows) {
    const format = row.format ?? "top-4";
    playoffConfigByCategory.set(row.categoryName, {
      format,
      qualifierCount: getPlayoffQualifierCount(format),
    });
  }

  const teamGroupMap = new Map<
    string,
    { groupId: string | null; groupName: string | null }
  >();
  for (const row of teamGroupRows) {
    if (!row.teamId) continue;
    teamGroupMap.set(row.teamId, {
      groupId: row.groupId ?? null,
      groupName: row.groupName ?? null,
    });
  }

  const standingsMap = new Map<
    string,
    {
      teamName: string;
      teamLogoUrl: string;
      category: string;
      matchesPlayed: number;
      wins: number;
      losses: number;
      ties: number;
      pointsFor: number;
      pointsAgainst: number;
    }
  >();

  const ensureTeam = (id: string, name: string, logoUrl: string, category: string) => {
    if (!standingsMap.has(id)) {
      standingsMap.set(id, {
        teamName: name,
        teamLogoUrl: logoUrl,
        category,
        matchesPlayed: 0,
        wins: 0,
        losses: 0,
        ties: 0,
        pointsFor: 0,
        pointsAgainst: 0,
      });
    }
  };

  const processedMatches: ProcessedStandingsMatch[] = [];

  for (const matchup of matchups) {
    const contrib = contributionFromFirstTwoSets(matchup.sets);
    if (!contrib) continue;

    ensureTeam(
      matchup.teamA.id,
      matchup.teamA.name,
      matchup.teamA.logoUrl,
      matchup.category,
    );
    ensureTeam(
      matchup.teamB.id,
      matchup.teamB.name,
      matchup.teamB.logoUrl,
      matchup.category,
    );

    const teamA = standingsMap.get(matchup.teamA.id)!;
    const teamB = standingsMap.get(matchup.teamB.id)!;

    teamA.matchesPlayed++;
    teamB.matchesPlayed++;
    teamA.pointsFor += contrib.pfA;
    teamA.pointsAgainst += contrib.pfB;
    teamB.pointsFor += contrib.pfB;
    teamB.pointsAgainst += contrib.pfA;

    if (contrib.ptsA === 2) {
      teamA.wins++;
      teamB.losses++;
    } else if (contrib.ptsB === 2) {
      teamB.wins++;
      teamA.losses++;
    } else {
      teamA.ties++;
      teamB.ties++;
    }

    processedMatches.push({
      teamAId: matchup.teamA.id,
      teamBId: matchup.teamB.id,
      ptsA: contrib.ptsA,
      ptsB: contrib.ptsB,
      pfA: contrib.pfA,
      pfB: contrib.pfB,
    });
  }

  // Partition by category, then by groupKey within category
  const byCategoryAndGroup = new Map<
    string,
    Map<string, { groupName: string | null; teams: TeamStanding[] }>
  >();

  for (const [teamId, stats] of standingsMap.entries()) {
    const standingsPoints = stats.wins * 2 + stats.ties;
    const pct = standingPct(stats.matchesPlayed, standingsPoints);
    const pointDifferential = stats.pointsFor - stats.pointsAgainst;

    const groupInfo = teamGroupMap.get(teamId) ?? { groupId: null, groupName: null };
    const groupKey = groupInfo.groupId ?? "__ungrouped__";

    if (!byCategoryAndGroup.has(stats.category)) {
      byCategoryAndGroup.set(stats.category, new Map());
    }
    const categoryMap = byCategoryAndGroup.get(stats.category)!;

    if (!categoryMap.has(groupKey)) {
      categoryMap.set(groupKey, { groupName: groupInfo.groupName, teams: [] });
    }
    categoryMap.get(groupKey)!.teams.push({
      teamId,
      ...stats,
      rank: 0,
      pct,
      pointDifferential,
      standingsPoints,
    });
  }

  const result: CategoryStandings[] = [];

  for (const [category, groupMap] of byCategoryAndGroup.entries()) {
    const playoffConfig = playoffConfigByCategory.get(category) ?? {
      format: "top-4" as const,
      qualifierCount: 4,
    };
    const hasMultipleGroups =
      Array.from(groupMap.keys()).filter((k) => k !== "__ungrouped__").length >= 2;

    // Sort sections: named groups alphabetically, ungrouped last
    const sortedGroupKeys = Array.from(groupMap.keys()).sort((a, b) => {
      if (a === "__ungrouped__") return 1;
      if (b === "__ungrouped__") return -1;
      return a.localeCompare(b);
    });

    const sections: StandingsSection[] = sortedGroupKeys.map((groupKey) => {
      const { groupName, teams } = groupMap.get(groupKey)!;
      const sectionIds = new Set(teams.map((t) => t.teamId));
      const sectionMatches = processedMatches.filter(
        (m) => sectionIds.has(m.teamAId) && sectionIds.has(m.teamBId),
      );
      const sorted = sortStandingsTeams(teams, sectionMatches);
      sorted.forEach((t, i) => {
        t.rank = i + 1;
      });

      return {
        // Only expose groupName when there are multiple sections to show (i.e. headers are needed)
        groupName: hasMultipleGroups
          ? groupKey === "__ungrouped__"
            ? "Sin grupo"
            : groupName
          : null,
        teams: sorted,
      };
    });

    result.push({
      category,
      playoffFormat: playoffConfig.format,
      playoffQualifierCount: playoffConfig.qualifierCount,
      sections,
    });
  }

  return result.sort((a, b) => a.category.localeCompare(b.category));
}

// ============== Public Schedule ==============

export type PublicMatchup = {
  id: string;
  label?: string;
  teamA: { name: string; logoUrl: string; isPlaceholder?: boolean };
  teamB: { name: string; logoUrl: string; isPlaceholder?: boolean };
  category: string;
  courtId: string | null;
  slotIndex: number | null;
  duration: number;
};

export type PublicScheduleEvent = {
  id: string;
  name: string;
  date: string;
  matchups: PublicMatchup[];
};

export type EventWithMatchups = {
  id: string;
  name: string;
  date: string;
  season: {
    id: string;
    name: string;
  };
  matchups: PublicMatchup[];
};

/**
 * Get all season events with their matchups for multi-page season schedule exports.
 */
export async function getEventsWithMatchupsBySeasonId(db: Database, seasonId: string) {
  const events = await db
    .select({
      id: schema.scheduleEvent.id,
      name: schema.scheduleEvent.name,
      date: schema.scheduleEvent.startTime,
      seasonId: schema.scheduleEvent.seasonId,
      seasonName: schema.season.name,
    })
    .from(schema.scheduleEvent)
    .innerJoin(schema.season, eq(schema.scheduleEvent.seasonId, schema.season.id))
    .where(eq(schema.scheduleEvent.seasonId, seasonId))
    .orderBy(asc(schema.scheduleEvent.startTime));

  if (events.length === 0) {
    return [];
  }

  const seasonMatchups = await getMatchupsBySeasonId(db, seasonId);
  const matchupsByEventId = new Map<string, typeof seasonMatchups>();

  for (const matchup of seasonMatchups) {
    if (!matchup.eventId) continue;
    const existing = matchupsByEventId.get(matchup.eventId) ?? [];
    existing.push(matchup);
    matchupsByEventId.set(matchup.eventId, existing);
  }

  return events.map((event) => {
    const eventMatchups = [...(matchupsByEventId.get(event.id) ?? [])].sort((a, b) => {
      const slotCompare = (a.slotIndex ?? 999) - (b.slotIndex ?? 999);
      if (slotCompare !== 0) return slotCompare;
      return (a.courtId ?? "Z").localeCompare(b.courtId ?? "Z");
    });

    return {
      id: event.id,
      name: event.name,
      date: event.date,
      season: {
        id: event.seasonId,
        name: event.seasonName,
      },
      matchups: eventMatchups.map((matchup) => ({
        id: matchup.id,
        label: undefined,
        teamA: { name: matchup.teamA.name, logoUrl: matchup.teamA.logoUrl },
        teamB: { name: matchup.teamB.name, logoUrl: matchup.teamB.logoUrl },
        category: matchup.category,
        courtId: matchup.courtId,
        slotIndex: matchup.slotIndex,
        duration: matchup.duration,
      })),
    } satisfies EventWithMatchups;
  });
}

/**
 * Get event with matchups and full set scores for scoring UI.
 * Used by EventMatchupsScoreTable when event is within 2 days of today.
 */
export async function getEventMatchupsWithScores(db: Database, eventId: string) {
  const [event] = await db
    .select({
      id: schema.scheduleEvent.id,
      name: schema.scheduleEvent.name,
      date: schema.scheduleEvent.startTime,
      seasonId: schema.scheduleEvent.seasonId,
    })
    .from(schema.scheduleEvent)
    .where(eq(schema.scheduleEvent.id, eventId))
    .limit(1);

  if (!event) return null;

  const matchups = await getMatchupsBySeasonId(db, event.seasonId);
  const eventMatchups = matchups
    .filter((m) => m.eventId === eventId)
    .sort((a, b) => (a.slotIndex ?? 999) - (b.slotIndex ?? 999));

  return {
    event: {
      id: event.id,
      name: event.name,
      date: event.date,
      seasonId: event.seasonId,
    },
    matchups: eventMatchups,
  };
}

/**
 * Get public schedule for a season - upcoming events with their matchups
 */
export async function getPublicSchedule(
  db: Database,
  seasonId: string,
  options?: { upcomingOnly?: boolean; limit?: number },
) {
  const { upcomingOnly = false, limit } = options ?? {};

  // Build the query conditions
  const conditions = [eq(schema.scheduleEvent.seasonId, seasonId)];

  if (upcomingOnly) {
    const yesterday = startOfDay(subDays(new Date(), 1));
    conditions.push(
      gte(schema.scheduleEvent.startTime, yesterday.toISOString().split("T")[0] ?? ""),
    );
  }

  // Get events
  const eventsQuery = db
    .select({
      id: schema.scheduleEvent.id,
      name: schema.scheduleEvent.name,
      date: schema.scheduleEvent.startTime,
    })
    .from(schema.scheduleEvent)
    .where(and(...conditions))
    .orderBy(asc(schema.scheduleEvent.startTime));

  const events = limit ? await eventsQuery.limit(limit) : await eventsQuery;

  if (events.length === 0) return [];

  // Get all matchups for these events
  const eventIds = events.map((e) => e.id);
  const matchups = await getMatchupsBySeasonId(db, seasonId);

  // Filter to only scheduled matchups for these events
  const scheduledMatchups = matchups.filter(
    (m) => m.eventId && eventIds.includes(m.eventId),
  );

  // Group matchups by event
  const matchupsByEvent = new Map<string, typeof scheduledMatchups>();
  for (const matchup of scheduledMatchups) {
    if (matchup.eventId) {
      const existing = matchupsByEvent.get(matchup.eventId) ?? [];
      existing.push(matchup);
      matchupsByEvent.set(matchup.eventId, existing);
    }
  }

  // Build the result with matchups grouped by event, sorted by slot
  return events.map((event) => {
    const eventMatchups = matchupsByEvent.get(event.id) ?? [];
    // Sort by slot index
    eventMatchups.sort((a, b) => (a.slotIndex ?? 0) - (b.slotIndex ?? 0));

    return {
      ...event,
      matchups: eventMatchups.map((m) => ({
        id: m.id,
        teamA: { name: m.teamA.name, logoUrl: m.teamA.logoUrl },
        teamB: { name: m.teamB.name, logoUrl: m.teamB.logoUrl },
        category: m.category,
        courtId: m.courtId,
        slotIndex: m.slotIndex,
        duration: m.duration,
      })),
    };
  });
}

/**
 * Get a single event with all scheduled matchups for PDF/details views.
 */
export async function getEventWithMatchupsById(db: Database, eventId: string) {
  const [event] = await db
    .select({
      id: schema.scheduleEvent.id,
      name: schema.scheduleEvent.name,
      date: schema.scheduleEvent.startTime,
      seasonId: schema.scheduleEvent.seasonId,
      seasonName: schema.season.name,
    })
    .from(schema.scheduleEvent)
    .innerJoin(schema.season, eq(schema.scheduleEvent.seasonId, schema.season.id))
    .where(eq(schema.scheduleEvent.id, eventId))
    .limit(1);

  if (!event) {
    return null;
  }

  const seasonMatchups = await getMatchupsBySeasonId(db, event.seasonId);
  const eventMatchups = seasonMatchups
    .filter((matchup) => matchup.eventId === eventId)
    .sort((a, b) => {
      const slotCompare = (a.slotIndex ?? 999) - (b.slotIndex ?? 999);
      if (slotCompare !== 0) return slotCompare;
      return (a.courtId ?? "Z").localeCompare(b.courtId ?? "Z");
    });

  return {
    id: event.id,
    name: event.name,
    date: event.date,
    season: {
      id: event.seasonId,
      name: event.seasonName,
    },
    matchups: eventMatchups.map((matchup) => ({
      id: matchup.id,
      teamA: { name: matchup.teamA.name, logoUrl: matchup.teamA.logoUrl },
      teamB: { name: matchup.teamB.name, logoUrl: matchup.teamB.logoUrl },
      category: matchup.category,
      courtId: matchup.courtId,
      slotIndex: matchup.slotIndex,
      duration: matchup.duration,
    })),
  } satisfies EventWithMatchups;
}
