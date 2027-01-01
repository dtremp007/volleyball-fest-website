import { addDays, format, getDay, parseISO } from "date-fns";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { v4 as uuidv4 } from "uuid";
import type { Database } from "~/lib/db";
import { getCategories, getCategoryById } from "~/lib/db/queries/category";
import {
  getStandingsBySeasonId,
  InvalidMatchupTeamError,
  MatchupNotFoundError,
  type EventWithMatchups,
  type TeamStanding,
} from "~/lib/db/queries/schedule";
import * as schema from "~/lib/db/schema";
import { getEnglishMatchupLabel } from "~/lib/playoffs/round-labels";
import { calculatePlayoffWinner } from "~/lib/playoffs/winner";
import { combineDateAndTime, getDatePart, getTimePart } from "~/lib/schedule/slot-times";
import type { PlayoffFormat } from "../schema/team.schema";

type Seed = {
  teamId: string;
  label: string;
  rank: number;
  groupName: string;
};

type GeneratedMatchup = {
  id: string;
  seasonId: string;
  categoryId: string;
  label: string;
  round: string;
  bestOf: number;
  duration: number;
};

type GeneratedMatchupTeam = {
  id: string;
  matchupId: string;
  slotIndex: number;
  teamId: string | null;
  label: string;
  dependsOn: string | null;
  dependencyType: PlayoffDependencyType;
};

type PlayoffTemplate = {
  matchups: GeneratedMatchup[];
  teams: GeneratedMatchupTeam[];
};

type PlayoffDependencyType = "winner" | "loser";

const PLAYOFF_ROUND_ORDER = [
  "round-of-16",
  "play-in",
  "quarter-final",
  "semifinal",
  "third-place",
  "final",
];
const PLAYOFF_ROUND_EVENT_INDEX: Record<string, number> = {
  "round-of-16": 0,
  "play-in": 0,
  "quarter-final": 0,
  semifinal: 1,
  "third-place": 2,
  final: 2,
};

export function getPlayoffQualifierCount(format: PlayoffFormat | null | undefined) {
  return Number((format ?? "top-4").slice("top-".length));
}

export async function getPlayoffScheduleEventsBySeasonId(db: Database, seasonId: string) {
  return await db
    .select({
      id: schema.playoffScheduleEvent.id,
      name: schema.playoffScheduleEvent.name,
      date: schema.playoffScheduleEvent.startTime,
      seasonId: schema.playoffScheduleEvent.seasonId,
    })
    .from(schema.playoffScheduleEvent)
    .where(eq(schema.playoffScheduleEvent.seasonId, seasonId))
    .orderBy(asc(schema.playoffScheduleEvent.startTime));
}

export async function createDefaultPlayoffScheduleEvents(db: Database, seasonId: string) {
  const existingPlayoffEvents = await getPlayoffScheduleEventsBySeasonId(db, seasonId);
  if (existingPlayoffEvents.length > 0) {
    throw new Error("Playoff dates already exist for this season.");
  }

  const [lastRegularSeasonEvent] = await db
    .select({ date: schema.scheduleEvent.startTime })
    .from(schema.scheduleEvent)
    .where(eq(schema.scheduleEvent.seasonId, seasonId))
    .orderBy(desc(schema.scheduleEvent.startTime))
    .limit(1);

  if (!lastRegularSeasonEvent) {
    throw new Error("Add regular season dates before creating playoff dates.");
  }

  const lastRegularSeasonDate = parseISO(getDatePart(lastRegularSeasonEvent.date));
  const daysUntilFollowingSaturday = (6 - getDay(lastRegularSeasonDate) + 7) % 7 || 7;
  const firstSaturday = addDays(lastRegularSeasonDate, daysUntilFollowingSaturday);
  const dates = [firstSaturday, addDays(firstSaturday, 7), addDays(firstSaturday, 8)];

  const events = dates.map((date) => {
    const dateOnly = format(date, "yyyy-MM-dd");
    return {
      id: uuidv4(),
      name: format(date, "MMM d, yyyy"),
      startTime: combineDateAndTime(dateOnly, getTimePart("")),
      seasonId,
    };
  });

  await db.insert(schema.playoffScheduleEvent).values(events);

  return events.map((event) => ({
    id: event.id,
    name: event.name,
    date: event.startTime,
    seasonId: event.seasonId,
  }));
}

export async function getPlayoffScheduleMatchupsBySeasonId(
  db: Database,
  seasonId: string,
) {
  const matchupRows = await db
    .select({
      id: schema.playoffMatchup.id,
      label: schema.playoffMatchup.label,
      category: schema.category.name,
      bestOf: schema.playoffMatchup.bestOf,
      duration: schema.playoffMatchup.duration,
      eventId: schema.playoffMatchup.eventId,
      courtId: schema.playoffMatchup.courtId,
      slotIndex: schema.playoffMatchup.slotIndex,
    })
    .from(schema.playoffMatchup)
    .innerJoin(schema.category, eq(schema.playoffMatchup.categoryId, schema.category.id))
    .leftJoin(
      schema.playoffScheduleEvent,
      eq(schema.playoffMatchup.eventId, schema.playoffScheduleEvent.id),
    )
    .where(eq(schema.playoffMatchup.seasonId, seasonId))
    .orderBy(
      sql`(${schema.playoffScheduleEvent.startTime} IS NULL) ASC`,
      asc(schema.playoffScheduleEvent.startTime),
      sql`(${schema.playoffMatchup.slotIndex} IS NULL) ASC`,
      asc(schema.playoffMatchup.slotIndex),
      asc(schema.playoffMatchup.label),
    );

  const matchupIds = matchupRows.map((matchup) => matchup.id);
  const teamRows =
    matchupIds.length > 0
      ? await db
          .select({
            id: schema.playoffMatchupTeam.id,
            matchupId: schema.playoffMatchupTeam.matchupId,
            slotIndex: schema.playoffMatchupTeam.slotIndex,
            teamId: schema.playoffMatchupTeam.teamId,
            teamName: schema.seasonTeam.name,
            teamLogoUrl: schema.seasonTeam.logoUrl,
            label: schema.playoffMatchupTeam.label,
            dependencyType: schema.playoffMatchupTeam.dependencyType,
          })
          .from(schema.playoffMatchupTeam)
          .innerJoin(
            schema.playoffMatchup,
            eq(schema.playoffMatchupTeam.matchupId, schema.playoffMatchup.id),
          )
          .leftJoin(
            schema.seasonTeam,
            and(
              eq(schema.playoffMatchupTeam.teamId, schema.seasonTeam.teamId),
              eq(schema.playoffMatchup.seasonId, schema.seasonTeam.seasonId),
            ),
          )
          .where(inArray(schema.playoffMatchupTeam.matchupId, matchupIds))
          .orderBy(
            asc(schema.playoffMatchupTeam.matchupId),
            asc(schema.playoffMatchupTeam.slotIndex),
          )
      : [];

  const teamsByMatchupId = teamRows.reduce((acc, row) => {
    const existing = acc.get(row.matchupId) ?? [];
    existing.push(row);
    acc.set(row.matchupId, existing);
    return acc;
  }, new Map<string, typeof teamRows>());

  return matchupRows.map((matchup) => ({
    ...matchup,
    teams: teamsByMatchupId.get(matchup.id) ?? [],
  }));
}

type PlayoffScheduleData = {
  seasonId: string;
  events: { id: string; name: string; date: string; startTime?: string }[];
  matchups: {
    id: string;
    eventId: string | null;
    courtId: string | null;
    slotIndex: number | null;
  }[];
};

export async function savePlayoffSchedule(db: Database, data: PlayoffScheduleData) {
  const { seasonId, events, matchups } = data;

  const existingEvents = await getPlayoffScheduleEventsBySeasonId(db, seasonId);
  const existingEventIds = new Set(existingEvents.map((event) => event.id));
  const nextEventIds = new Set(events.map((event) => event.id));

  const statements: BatchItem<"sqlite">[] = [];

  for (const existingEvent of existingEvents) {
    if (!nextEventIds.has(existingEvent.id)) {
      statements.push(
        db
          .update(schema.playoffMatchup)
          .set({ eventId: null, courtId: null, slotIndex: null })
          .where(eq(schema.playoffMatchup.eventId, existingEvent.id)),
        db
          .delete(schema.playoffScheduleEvent)
          .where(eq(schema.playoffScheduleEvent.id, existingEvent.id)),
      );
    }
  }

  for (const event of events) {
    statements.push(
      existingEventIds.has(event.id)
        ? db
            .update(schema.playoffScheduleEvent)
            .set({ name: event.name, startTime: event.date })
            .where(eq(schema.playoffScheduleEvent.id, event.id))
        : db.insert(schema.playoffScheduleEvent).values({
            id: event.id,
            name: event.name,
            startTime: event.date,
            seasonId,
          }),
    );
  }

  for (const matchup of matchups) {
    statements.push(
      db
        .update(schema.playoffMatchup)
        .set({
          eventId: matchup.eventId,
          courtId: matchup.courtId,
          slotIndex: matchup.slotIndex,
        })
        .where(
          and(
            eq(schema.playoffMatchup.id, matchup.id),
            eq(schema.playoffMatchup.seasonId, seasonId),
          ),
        ),
    );
  }

  // One atomic batch: a dropped connection can't leave a half-saved schedule.
  const [first, ...rest] = statements;
  if (first) await db.batch([first, ...rest]);
}

export async function autoSchedulePlayoffMatchups(db: Database, seasonId: string) {
  const [events, matchups, dependencyRows, categories] = await Promise.all([
    getPlayoffScheduleEventsBySeasonId(db, seasonId),
    db
      .select({
        id: schema.playoffMatchup.id,
        round: schema.playoffMatchup.round,
        label: schema.playoffMatchup.label,
        categoryId: schema.playoffMatchup.categoryId,
      })
      .from(schema.playoffMatchup)
      .where(eq(schema.playoffMatchup.seasonId, seasonId)),
    db
      .select({
        matchupId: schema.playoffMatchupTeam.matchupId,
        dependsOn: schema.playoffMatchupTeam.dependsOn,
      })
      .from(schema.playoffMatchupTeam)
      .innerJoin(
        schema.playoffMatchup,
        eq(schema.playoffMatchupTeam.matchupId, schema.playoffMatchup.id),
      )
      .where(eq(schema.playoffMatchup.seasonId, seasonId)),
    getCategories(db),
  ]);

  const orderedEvents = [...events].sort((a, b) => a.date.localeCompare(b.date));
  const orderedCategoryIds = categories.map((category) => category.id);
  if (orderedEvents.length === 0 || matchups.length === 0) {
    return {
      scheduledCount: 0,
      unscheduledCount: matchups.length,
    };
  }

  const dependenciesByMatchupId = dependencyRows.reduce((acc, row) => {
    if (!row.dependsOn) return acc;
    const dependencies = acc.get(row.matchupId) ?? new Set<string>();
    dependencies.add(row.dependsOn);
    acc.set(row.matchupId, dependencies);
    return acc;
  }, new Map<string, Set<string>>());

  const eventIndexByMatchupId = new Map<string, number>();
  const courtSlotCounts = new Map<string, number>();
  const scheduledMatchupIds = new Set<string>();
  const courts = ["A", "B"] as const;
  const statements: BatchItem<"sqlite">[] = [];
  const place = (
    matchupId: string,
    placement: { eventId: string; courtId: string; slotIndex: number },
  ) => {
    statements.push(
      db
        .update(schema.playoffMatchup)
        .set(placement)
        .where(eq(schema.playoffMatchup.id, matchupId)),
    );
  };
  const lastEventIndex = orderedEvents.length - 1;
  const lastEvent = orderedEvents[lastEventIndex];

  const lastDayMatchups = [...matchups].sort((a, b) =>
    comparePlayoffLastDayMatchups(a, b, orderedCategoryIds),
  );
  if (lastEvent) {
    for (const matchup of lastDayMatchups) {
      if (!isLastDayPlayoffMatchup(matchup, orderedCategoryIds)) continue;

      const countKey = `${lastEvent.id}:B`;
      const slotIndex = courtSlotCounts.get(countKey) ?? 0;

      place(matchup.id, { eventId: lastEvent.id, courtId: "B", slotIndex });

      courtSlotCounts.set(countKey, slotIndex + 1);
      eventIndexByMatchupId.set(matchup.id, lastEventIndex);
      scheduledMatchupIds.add(matchup.id);
    }
  }

  const orderedMatchups = [...matchups].sort((a, b) => {
    const roundA = PLAYOFF_ROUND_ORDER.indexOf(a.round);
    const roundB = PLAYOFF_ROUND_ORDER.indexOf(b.round);
    const normalizedRoundA = roundA === -1 ? PLAYOFF_ROUND_ORDER.length : roundA;
    const normalizedRoundB = roundB === -1 ? PLAYOFF_ROUND_ORDER.length : roundB;

    if (normalizedRoundA !== normalizedRoundB) return normalizedRoundA - normalizedRoundB;
    if (a.categoryId !== b.categoryId) return a.categoryId.localeCompare(b.categoryId);
    return a.label.localeCompare(b.label, undefined, { numeric: true });
  });

  for (const matchup of orderedMatchups) {
    if (scheduledMatchupIds.has(matchup.id)) continue;

    const dependencyEventIndexes = [...(dependenciesByMatchupId.get(matchup.id) ?? [])]
      .map((dependencyId) => eventIndexByMatchupId.get(dependencyId))
      .filter((eventIndex): eventIndex is number => eventIndex !== undefined);

    const minimumDependencyEventIndex =
      dependencyEventIndexes.length > 0 ? Math.max(...dependencyEventIndexes) : 0;
    const preferredEventIndex = PLAYOFF_ROUND_EVENT_INDEX[matchup.round] ?? 0;
    const latestEventIndex =
      lastEvent &&
      !isLastDayPlayoffMatchup(matchup, orderedCategoryIds) &&
      orderedEvents.length > 1
        ? orderedEvents.length - 2
        : orderedEvents.length - 1;
    const eventIndex = Math.min(
      Math.max(preferredEventIndex, minimumDependencyEventIndex),
      latestEventIndex,
    );
    const courtId = courts[scheduledMatchupIds.size % courts.length];
    const countKey = `${orderedEvents[eventIndex]?.id}:${courtId}`;
    const slotIndex = courtSlotCounts.get(countKey) ?? 0;

    const event = orderedEvents[eventIndex];
    if (!event) continue;

    place(matchup.id, { eventId: event.id, courtId, slotIndex });

    courtSlotCounts.set(countKey, slotIndex + 1);
    eventIndexByMatchupId.set(matchup.id, eventIndex);
    scheduledMatchupIds.add(matchup.id);
  }

  // Every placement is computed before anything is written, then saved atomically.
  const [first, ...rest] = statements;
  if (first) await db.batch([first, ...rest]);

  const scheduledCount = scheduledMatchupIds.size;
  return {
    scheduledCount,
    unscheduledCount: matchups.length - scheduledCount,
  };
}

function isLastDayPlayoffMatchup(
  matchup: { categoryId: string; round: string },
  orderedCategoryIds: string[],
) {
  if (matchup.round === "final") {
    return orderedCategoryIds.includes(matchup.categoryId);
  }

  const lastCategoryId = orderedCategoryIds[orderedCategoryIds.length - 1];
  return matchup.round === "third-place" && matchup.categoryId === lastCategoryId;
}

function comparePlayoffLastDayMatchups(
  a: { categoryId: string; round: string; label: string },
  b: { categoryId: string; round: string; label: string },
  orderedCategoryIds: string[],
) {
  const rankA = getPlayoffLastDayRank(a, orderedCategoryIds);
  const rankB = getPlayoffLastDayRank(b, orderedCategoryIds);

  if (rankA !== rankB) return rankA - rankB;
  return a.label.localeCompare(b.label, undefined, { numeric: true });
}

function getPlayoffLastDayRank(
  matchup: { categoryId: string; round: string },
  orderedCategoryIds: string[],
) {
  const lastIndex = orderedCategoryIds.length - 1;
  const lastCategoryId = lastIndex >= 0 ? orderedCategoryIds[lastIndex] : undefined;
  const categoryIndex = orderedCategoryIds.indexOf(matchup.categoryId);

  if (matchup.round === "final") {
    if (categoryIndex === -1) return 99;
    if (categoryIndex === lastIndex) return lastIndex + 1;
    return categoryIndex;
  }

  if (matchup.round === "third-place" && matchup.categoryId === lastCategoryId) {
    return lastIndex;
  }

  return 99;
}

export async function getPlayoffGraph(
  db: Database,
  params: { seasonId: string; categoryId: string },
) {
  const [matchups, matchupTeams, points] = await Promise.all([
    db
      .select({
        id: schema.playoffMatchup.id,
        seasonId: schema.playoffMatchup.seasonId,
        categoryId: schema.playoffMatchup.categoryId,
        categoryName: schema.category.name,
        label: schema.playoffMatchup.label,
        round: schema.playoffMatchup.round,
        bestOf: schema.playoffMatchup.bestOf,
        eventId: schema.playoffMatchup.eventId,
        eventName: schema.playoffScheduleEvent.name,
        eventStartTime: schema.playoffScheduleEvent.startTime,
        courtId: schema.playoffMatchup.courtId,
        duration: schema.playoffMatchup.duration,
      })
      .from(schema.playoffMatchup)
      .innerJoin(
        schema.category,
        eq(schema.playoffMatchup.categoryId, schema.category.id),
      )
      .leftJoin(
        schema.playoffScheduleEvent,
        eq(schema.playoffMatchup.eventId, schema.playoffScheduleEvent.id),
      )
      .where(
        and(
          eq(schema.playoffMatchup.seasonId, params.seasonId),
          eq(schema.playoffMatchup.categoryId, params.categoryId),
        ),
      )
      .orderBy(asc(schema.playoffMatchup.round), asc(schema.playoffMatchup.label)),
    db
      .select({
        id: schema.playoffMatchupTeam.id,
        matchupId: schema.playoffMatchupTeam.matchupId,
        slotIndex: schema.playoffMatchupTeam.slotIndex,
        teamId: schema.playoffMatchupTeam.teamId,
        teamName: schema.seasonTeam.name,
        teamLogoUrl: schema.seasonTeam.logoUrl,
        label: schema.playoffMatchupTeam.label,
        dependsOn: schema.playoffMatchupTeam.dependsOn,
        dependencyType: schema.playoffMatchupTeam.dependencyType,
      })
      .from(schema.playoffMatchupTeam)
      .innerJoin(
        schema.playoffMatchup,
        eq(schema.playoffMatchupTeam.matchupId, schema.playoffMatchup.id),
      )
      .leftJoin(
        schema.seasonTeam,
        and(
          eq(schema.playoffMatchupTeam.teamId, schema.seasonTeam.teamId),
          eq(schema.playoffMatchup.seasonId, schema.seasonTeam.seasonId),
        ),
      )
      .where(
        and(
          eq(schema.playoffMatchup.seasonId, params.seasonId),
          eq(schema.playoffMatchup.categoryId, params.categoryId),
        ),
      )
      .orderBy(
        asc(schema.playoffMatchupTeam.matchupId),
        asc(schema.playoffMatchupTeam.slotIndex),
      ),
    db
      .select({
        matchupId: schema.playoffPoint.matchupId,
        teamId: schema.playoffPoint.teamId,
        set: schema.playoffPoint.set,
        points: schema.playoffPoint.points,
      })
      .from(schema.playoffPoint)
      .innerJoin(
        schema.playoffMatchup,
        eq(schema.playoffPoint.matchupId, schema.playoffMatchup.id),
      )
      .where(
        and(
          eq(schema.playoffMatchup.seasonId, params.seasonId),
          eq(schema.playoffMatchup.categoryId, params.categoryId),
        ),
      ),
  ]);

  const teamsByMatchupId = new Map<string, typeof matchupTeams>();
  for (const team of matchupTeams) {
    const existing = teamsByMatchupId.get(team.matchupId) ?? [];
    existing.push(team);
    teamsByMatchupId.set(team.matchupId, existing);
  }

  const pointsByMatchupId = new Map<string, typeof points>();
  for (const point of points) {
    const existing = pointsByMatchupId.get(point.matchupId) ?? [];
    existing.push(point);
    pointsByMatchupId.set(point.matchupId, existing);
  }

  return {
    hasGraph: matchups.length > 0,
    matchups: matchups.map((matchup) => ({
      ...matchup,
      teams: teamsByMatchupId.get(matchup.id) ?? [],
      points: pointsByMatchupId.get(matchup.id) ?? [],
    })),
  };
}

export async function getPlayoffGraphsBySeason(db: Database, seasonId: string) {
  const [categories, matchups, matchupTeams, points] = await Promise.all([
    getCategories(db),
    db
      .select({
        id: schema.playoffMatchup.id,
        seasonId: schema.playoffMatchup.seasonId,
        categoryId: schema.playoffMatchup.categoryId,
        categoryName: schema.category.name,
        label: schema.playoffMatchup.label,
        round: schema.playoffMatchup.round,
        bestOf: schema.playoffMatchup.bestOf,
        eventId: schema.playoffMatchup.eventId,
        eventName: schema.playoffScheduleEvent.name,
        eventStartTime: schema.playoffScheduleEvent.startTime,
        courtId: schema.playoffMatchup.courtId,
        duration: schema.playoffMatchup.duration,
      })
      .from(schema.playoffMatchup)
      .innerJoin(
        schema.category,
        eq(schema.playoffMatchup.categoryId, schema.category.id),
      )
      .leftJoin(
        schema.playoffScheduleEvent,
        eq(schema.playoffMatchup.eventId, schema.playoffScheduleEvent.id),
      )
      .where(eq(schema.playoffMatchup.seasonId, seasonId))
      .orderBy(
        asc(schema.playoffMatchup.categoryId),
        asc(schema.playoffMatchup.round),
        asc(schema.playoffMatchup.label),
      ),
    db
      .select({
        id: schema.playoffMatchupTeam.id,
        matchupId: schema.playoffMatchupTeam.matchupId,
        slotIndex: schema.playoffMatchupTeam.slotIndex,
        teamId: schema.playoffMatchupTeam.teamId,
        teamName: schema.seasonTeam.name,
        teamLogoUrl: schema.seasonTeam.logoUrl,
        label: schema.playoffMatchupTeam.label,
        dependsOn: schema.playoffMatchupTeam.dependsOn,
        dependencyType: schema.playoffMatchupTeam.dependencyType,
      })
      .from(schema.playoffMatchupTeam)
      .innerJoin(
        schema.playoffMatchup,
        eq(schema.playoffMatchupTeam.matchupId, schema.playoffMatchup.id),
      )
      .leftJoin(
        schema.seasonTeam,
        and(
          eq(schema.playoffMatchupTeam.teamId, schema.seasonTeam.teamId),
          eq(schema.playoffMatchup.seasonId, schema.seasonTeam.seasonId),
        ),
      )
      .where(eq(schema.playoffMatchup.seasonId, seasonId))
      .orderBy(
        asc(schema.playoffMatchupTeam.matchupId),
        asc(schema.playoffMatchupTeam.slotIndex),
      ),
    db
      .select({
        matchupId: schema.playoffPoint.matchupId,
        teamId: schema.playoffPoint.teamId,
        set: schema.playoffPoint.set,
        points: schema.playoffPoint.points,
        categoryId: schema.playoffMatchup.categoryId,
      })
      .from(schema.playoffPoint)
      .innerJoin(
        schema.playoffMatchup,
        eq(schema.playoffPoint.matchupId, schema.playoffMatchup.id),
      )
      .where(eq(schema.playoffMatchup.seasonId, seasonId)),
  ]);

  const teamsByMatchupId = new Map<string, typeof matchupTeams>();
  for (const team of matchupTeams) {
    const existing = teamsByMatchupId.get(team.matchupId) ?? [];
    existing.push(team);
    teamsByMatchupId.set(team.matchupId, existing);
  }

  const pointsByMatchupId = new Map<string, typeof points>();
  const categoryIdsWithScores = new Set<string>();
  for (const point of points) {
    categoryIdsWithScores.add(point.categoryId);
    const existing = pointsByMatchupId.get(point.matchupId) ?? [];
    existing.push(point);
    pointsByMatchupId.set(point.matchupId, existing);
  }

  const matchupsByCategoryId = new Map<string, typeof matchups>();
  for (const matchup of matchups) {
    const existing = matchupsByCategoryId.get(matchup.categoryId) ?? [];
    existing.push(matchup);
    matchupsByCategoryId.set(matchup.categoryId, existing);
  }

  return {
    categories,
    graphs: categories.map((category) => {
      const categoryMatchups = matchupsByCategoryId.get(category.id) ?? [];

      return {
        category,
        graph: {
          hasGraph: categoryMatchups.length > 0,
          hasScores: categoryIdsWithScores.has(category.id),
          matchups: categoryMatchups.map((matchup) => ({
            ...matchup,
            teams: teamsByMatchupId.get(matchup.id) ?? [],
            points: pointsByMatchupId.get(matchup.id) ?? [],
          })),
        },
      };
    }),
  };
}

export async function hasPlayoffGraph(
  db: Database,
  params: { seasonId: string; categoryId: string },
) {
  const [matchup] = await db
    .select({ id: schema.playoffMatchup.id })
    .from(schema.playoffMatchup)
    .where(
      and(
        eq(schema.playoffMatchup.seasonId, params.seasonId),
        eq(schema.playoffMatchup.categoryId, params.categoryId),
      ),
    )
    .limit(1);

  return Boolean(matchup);
}

export async function hasPlayoffScores(
  db: Database,
  params: { seasonId: string; categoryId: string },
) {
  const [point] = await db
    .select({ matchupId: schema.playoffPoint.matchupId })
    .from(schema.playoffPoint)
    .innerJoin(
      schema.playoffMatchup,
      eq(schema.playoffPoint.matchupId, schema.playoffMatchup.id),
    )
    .where(
      and(
        eq(schema.playoffMatchup.seasonId, params.seasonId),
        eq(schema.playoffMatchup.categoryId, params.categoryId),
      ),
    )
    .limit(1);

  return Boolean(point);
}

export async function getPlayoffEventMatchupsWithScores(db: Database, eventId: string) {
  const [event] = await db
    .select({
      id: schema.playoffScheduleEvent.id,
      name: schema.playoffScheduleEvent.name,
      date: schema.playoffScheduleEvent.startTime,
      seasonId: schema.playoffScheduleEvent.seasonId,
    })
    .from(schema.playoffScheduleEvent)
    .where(eq(schema.playoffScheduleEvent.id, eventId))
    .limit(1);

  if (!event) return null;

  const matchups = await getPlayoffScheduleMatchupsBySeasonId(db, event.seasonId);
  const eventMatchups = matchups
    .filter((matchup) => matchup.eventId === eventId)
    .sort((a, b) => {
      const slotCompare = (a.slotIndex ?? 999) - (b.slotIndex ?? 999);
      if (slotCompare !== 0) return slotCompare;
      return (a.courtId ?? "Z").localeCompare(b.courtId ?? "Z");
    });

  const matchupIds = eventMatchups.map((matchup) => matchup.id);
  const pointRows =
    matchupIds.length > 0
      ? await db
          .select({
            matchupId: schema.playoffPoint.matchupId,
            teamId: schema.playoffPoint.teamId,
            set: schema.playoffPoint.set,
            points: schema.playoffPoint.points,
          })
          .from(schema.playoffPoint)
          .where(inArray(schema.playoffPoint.matchupId, matchupIds))
      : [];

  const pointsByMatchupId = pointRows.reduce((acc, point) => {
    const existing = acc.get(point.matchupId) ?? [];
    existing.push(point);
    acc.set(point.matchupId, existing);
    return acc;
  }, new Map<string, typeof pointRows>());

  return {
    event,
    matchups: eventMatchups.map((matchup) => ({
      ...matchup,
      points: pointsByMatchupId.get(matchup.id) ?? [],
    })),
  };
}

export async function getPlayoffEventWithMatchupsById(db: Database, eventId: string) {
  const result = await getPlayoffEventMatchupsWithScores(db, eventId);
  if (!result) return null;

  const { event, matchups } = result;

  return {
    id: event.id,
    name: event.name,
    date: event.date,
    matchups: matchups.map((matchup) => {
      const teams = [...matchup.teams].sort((a, b) => a.slotIndex - b.slotIndex);
      const teamA = teams[0];
      const teamB = teams[1];

      return {
        id: matchup.id,
        label: matchup.label,
        teamA: { name: teamA?.teamName ?? teamA?.label ?? "TBD" },
        teamB: { name: teamB?.teamName ?? teamB?.label ?? "TBD" },
        category: matchup.category,
        courtId: matchup.courtId,
        slotIndex: matchup.slotIndex,
        duration: matchup.duration,
      };
    }),
  };
}

export async function getPlayoffEventsWithMatchupsBySeasonId(
  db: Database,
  seasonId: string,
) {
  const events = await db
    .select({
      id: schema.playoffScheduleEvent.id,
      name: schema.playoffScheduleEvent.name,
      date: schema.playoffScheduleEvent.startTime,
      seasonId: schema.playoffScheduleEvent.seasonId,
      seasonName: schema.season.name,
    })
    .from(schema.playoffScheduleEvent)
    .innerJoin(schema.season, eq(schema.playoffScheduleEvent.seasonId, schema.season.id))
    .where(eq(schema.playoffScheduleEvent.seasonId, seasonId))
    .orderBy(asc(schema.playoffScheduleEvent.startTime));

  if (events.length === 0) {
    return [];
  }

  const seasonMatchups = await getPlayoffScheduleMatchupsBySeasonId(db, seasonId);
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
      matchups: eventMatchups.map((matchup) => {
        const teams = [...matchup.teams].sort((a, b) => a.slotIndex - b.slotIndex);
        const teamA = teams[0];
        const teamB = teams[1];

        return {
          id: matchup.id,
          label: matchup.label,
          teamA: {
            name: teamA?.teamName ?? teamA?.label ?? "TBD",
            logoUrl: teamA?.teamLogoUrl ?? "",
            isPlaceholder: !teamA?.teamId,
          },
          teamB: {
            name: teamB?.teamName ?? teamB?.label ?? "TBD",
            logoUrl: teamB?.teamLogoUrl ?? "",
            isPlaceholder: !teamB?.teamId,
          },
          category: matchup.category,
          courtId: matchup.courtId,
          slotIndex: matchup.slotIndex,
          duration: matchup.duration,
        };
      }),
    } satisfies EventWithMatchups;
  });
}

export class PlayoffDownstreamScoresError extends Error {
  constructor(readonly matchupLabels: string[]) {
    super(
      `This score would change who advances, but later games already have scores: ${matchupLabels.join(", ")}.`,
    );
    this.name = "PlayoffDownstreamScoresError";
  }
}

type SavePlayoffSetScoreParams = {
  seasonId: string;
  matchupId: string;
  teamId: string;
  set: number;
  /** `null` removes the score, taking back any advancement it earned. */
  points: number | null;
  /** Clear the scores of later games that depend on a replaced team. */
  forceOverwrite?: boolean;
};

const BUSY_RETRY_DELAYS_MS = [25, 50, 100, 200, 400];

function isDatabaseBusy(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    ("code" in error && String(error.code).startsWith("SQLITE_BUSY")) ||
    isDatabaseBusy(error.cause)
  );
}

/**
 * Save or clear one set score and advance teams through the bracket, all or nothing.
 *
 * This is a write transaction rather than a batch: who advances depends on the points
 * already saved, and both teams' scores are often submitted at the same moment. Reading
 * outside the write lock would let the two requests miss each other's points.
 */
export async function savePlayoffSetScore(
  db: Database,
  params: SavePlayoffSetScoreParams,
) {
  for (let attempt = 0; ; attempt++) {
    try {
      await db.transaction((tx) => applyPlayoffSetScore(tx, params));
      return;
    } catch (error) {
      const delay = BUSY_RETRY_DELAYS_MS[attempt];
      if (delay === undefined || !isDatabaseBusy(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, delay * (0.5 + Math.random())));
    }
  }
}

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

async function applyPlayoffSetScore(tx: Transaction, params: SavePlayoffSetScoreParams) {
  const [matchupRow] = await tx
    .select({
      seasonId: schema.playoffMatchup.seasonId,
      categoryId: schema.playoffMatchup.categoryId,
      bestOf: schema.playoffMatchup.bestOf,
    })
    .from(schema.playoffMatchup)
    .where(eq(schema.playoffMatchup.id, params.matchupId))
    .limit(1);

  if (!matchupRow || matchupRow.seasonId !== params.seasonId) {
    throw new MatchupNotFoundError("Playoff matchup not found.");
  }

  const inBracket = and(
    eq(schema.playoffMatchup.seasonId, params.seasonId),
    eq(schema.playoffMatchup.categoryId, matchupRow.categoryId),
  );

  const slots = await tx
    .select({
      id: schema.playoffMatchupTeam.id,
      matchupId: schema.playoffMatchupTeam.matchupId,
      matchupLabel: schema.playoffMatchup.label,
      teamId: schema.playoffMatchupTeam.teamId,
      dependsOn: schema.playoffMatchupTeam.dependsOn,
      dependencyType: schema.playoffMatchupTeam.dependencyType,
    })
    .from(schema.playoffMatchupTeam)
    .innerJoin(
      schema.playoffMatchup,
      eq(schema.playoffMatchupTeam.matchupId, schema.playoffMatchup.id),
    )
    .where(inBracket);

  const teams = slots.filter((slot) => slot.matchupId === params.matchupId);
  if (params.points === null) {
    const removed = await tx
      .delete(schema.playoffPoint)
      .where(
        and(
          eq(schema.playoffPoint.matchupId, params.matchupId),
          eq(schema.playoffPoint.teamId, params.teamId),
          eq(schema.playoffPoint.set, params.set),
        ),
      )
      .returning({ set: schema.playoffPoint.set });
    // Repeating a clear whose response got lost is harmless.
    if (removed.length === 0) return;
  } else {
    if (!teams.some((team) => team.teamId === params.teamId)) {
      throw new InvalidMatchupTeamError();
    }
    await tx
      .insert(schema.playoffPoint)
      .values({
        matchupId: params.matchupId,
        seasonId: params.seasonId,
        teamId: params.teamId,
        set: params.set,
        points: params.points,
      })
      .onConflictDoUpdate({
        target: [
          schema.playoffPoint.matchupId,
          schema.playoffPoint.teamId,
          schema.playoffPoint.set,
        ],
        set: { points: params.points },
      });
  }

  const points = await tx
    .select({
      matchupId: schema.playoffPoint.matchupId,
      teamId: schema.playoffPoint.teamId,
      set: schema.playoffPoint.set,
      points: schema.playoffPoint.points,
    })
    .from(schema.playoffPoint)
    .innerJoin(
      schema.playoffMatchup,
      eq(schema.playoffPoint.matchupId, schema.playoffMatchup.id),
    )
    .where(inBracket);

  const winner = calculatePlayoffWinner({
    bestOf: matchupRow.bestOf,
    teams,
    points: points.filter((point) => point.matchupId === params.matchupId),
  });

  const changedSlots = slots
    .filter((slot) => slot.dependsOn === params.matchupId)
    .map((slot) => ({
      ...slot,
      nextTeamId:
        (slot.dependencyType === "loser" ? winner?.loserTeamId : winner?.winnerTeamId) ??
        null,
    }))
    .filter((slot) => slot.nextTeamId !== slot.teamId);
  if (changedSlots.length === 0) return;

  // Filling an empty slot is normal progress. Replacing a team invalidates that game
  // and everything fed by it.
  const invalidated = new Map<string, string>();
  const orphanedSlotIds: string[] = [];
  const queue = changedSlots.filter((slot) => slot.teamId !== null);
  for (const slot of queue) {
    if (invalidated.has(slot.matchupId)) continue;
    invalidated.set(slot.matchupId, slot.matchupLabel);
    for (const dependent of slots) {
      if (dependent.dependsOn !== slot.matchupId) continue;
      if (dependent.teamId !== null) orphanedSlotIds.push(dependent.id);
      queue.push({ ...dependent, nextTeamId: null });
    }
  }

  const scoredMatchupIds = new Set(points.map((point) => point.matchupId));
  const conflicts = [...invalidated].filter(([id]) => scoredMatchupIds.has(id));
  if (conflicts.length > 0) {
    if (!params.forceOverwrite) {
      throw new PlayoffDownstreamScoresError(
        conflicts.map(([, label]) => getEnglishMatchupLabel(label)),
      );
    }
    await tx.delete(schema.playoffPoint).where(
      inArray(
        schema.playoffPoint.matchupId,
        conflicts.map(([id]) => id),
      ),
    );
  }

  if (orphanedSlotIds.length > 0) {
    await tx
      .update(schema.playoffMatchupTeam)
      .set({ teamId: null })
      .where(inArray(schema.playoffMatchupTeam.id, orphanedSlotIds));
  }
  for (const slot of changedSlots) {
    await tx
      .update(schema.playoffMatchupTeam)
      .set({ teamId: slot.nextTeamId })
      .where(eq(schema.playoffMatchupTeam.id, slot.id));
  }
}

export async function clearPlayoffGraph(
  db: Database,
  params: { seasonId: string; categoryId: string },
) {
  if (await hasPlayoffScores(db, params)) {
    throw new Error("Cannot clear playoff graph after scores have been entered");
  }

  await db
    .delete(schema.playoffMatchup)
    .where(
      and(
        eq(schema.playoffMatchup.seasonId, params.seasonId),
        eq(schema.playoffMatchup.categoryId, params.categoryId),
      ),
    );
}

export async function generatePlayoffGraph(
  db: Database,
  params: {
    seasonId: string;
    categoryId: string;
    format: PlayoffFormat;
  },
) {
  if (await hasPlayoffGraph(db, params)) {
    throw new Error("Playoff graph already exists for this category");
  }

  const generated = await buildPlayoffGraphFromStandings(db, params);

  await db.batch([
    db
      .update(schema.category)
      .set({ playoffFormat: params.format })
      .where(eq(schema.category.id, params.categoryId)),
    db.insert(schema.playoffMatchup).values(generated.matchups),
    db.insert(schema.playoffMatchupTeam).values(generated.teams),
  ]);

  return {
    matchupsGenerated: generated.matchups.length,
    slotsGenerated: generated.teams.length,
  };
}

async function buildPlayoffGraphFromStandings(
  db: Database,
  params: {
    seasonId: string;
    categoryId: string;
    format: PlayoffFormat;
  },
): Promise<PlayoffTemplate> {
  const category = await getCategoryById(db, params.categoryId);
  if (!category) {
    throw new Error("Category not found");
  }

  const standings = await getStandingsBySeasonId(db, params.seasonId);
  const categoryStandings = standings.find((item) => item.category === category.name);
  if (!categoryStandings) {
    throw new Error("No standings found for this category");
  }

  return buildPlayoffTemplate(params, categoryStandings.sections);
}

export function buildPlayoffTemplate(
  params: { seasonId: string; categoryId: string; format: PlayoffFormat },
  sections: Array<{ groupName: string | null; teams: TeamStanding[] }>,
): PlayoffTemplate {
  const required = getPlayoffQualifierCount(params.format);

  // Standings only expose group names when a category has 2+ groups, so a
  // single-group (or ungrouped) category arrives as one unnamed section.
  if (sections.length === 1) {
    const [section] = sections;
    if (section.teams.length < required) {
      throw new Error(
        `Top ${required} playoff generation requires at least ${required} teams`,
      );
    }
    return buildSingleGroupTemplate(params, section.teams);
  }

  const namedSections = sections.filter((section) => section.groupName);
  if (namedSections.length !== 2) {
    throw new Error("Playoff generation supports categories with one or two groups");
  }

  const [groupA, groupB] = namedSections.map((section) => ({
    name: section.groupName!,
    teams: section.teams,
  }));

  const seedCount = Math.min(groupA.teams.length, groupB.teams.length);
  if (seedCount < required) {
    throw new Error(
      `Top ${required} playoff generation requires at least ${required} teams per group`,
    );
  }

  switch (params.format) {
    case "top-8":
      return buildTopEightTemplate(params, groupA, groupB);
    case "top-6":
      return buildTopSixTemplate(params, groupA, groupB);
    case "top-5":
      return buildTopFiveTemplate(params, groupA, groupB);
    case "top-4":
      return buildTopFourTemplate(params, groupA, groupB);
  }
}

// One group: "Top N" means the top N teams overall (seeded #1..#N) feed a
// single bracket that ends in semifinals, third place and final.
//   Top 4: SF #1 v #4, #2 v #3
//   Top 5: play-in #4 v #5; SF #1 v winner, #2 v #3
//   Top 6: play-ins #4 v #5, #3 v #6; #1 and #2 get byes to the semifinals
//   Top 8: QF #1 v #8, #4 v #5, #2 v #7, #3 v #6
function buildSingleGroupTemplate(
  params: { seasonId: string; categoryId: string; format: PlayoffFormat },
  teams: TeamStanding[],
): PlayoffTemplate {
  const s = buildSeeds("#", teams, getPlayoffQualifierCount(params.format));
  const sf1 = matchup(params, "Semifinal 1", "semifinal");
  const sf2 = matchup(params, "Semifinal 2", "semifinal");
  const thirdPlace = matchup(params, "Tercer Lugar", "third-place");
  const final = matchup(params, "Final", "final");
  const tail = {
    matchups: [sf1, sf2, thirdPlace, final],
    teams: [
      dependencySlot(thirdPlace.id, 0, "Loser Semifinal 1", sf1.id, "loser"),
      dependencySlot(thirdPlace.id, 1, "Loser Semifinal 2", sf2.id, "loser"),
      dependencySlot(final.id, 0, "Winner Semifinal 1", sf1.id),
      dependencySlot(final.id, 1, "Winner Semifinal 2", sf2.id),
    ],
  };

  switch (params.format) {
    case "top-4":
      return {
        matchups: tail.matchups,
        teams: [
          concreteSlot(sf1.id, 0, s[0]),
          concreteSlot(sf1.id, 1, s[3]),
          concreteSlot(sf2.id, 0, s[1]),
          concreteSlot(sf2.id, 1, s[2]),
          ...tail.teams,
        ],
      };
    case "top-5": {
      const m1 = matchup(params, "Match 1", "play-in");
      return {
        matchups: [m1, ...tail.matchups],
        teams: [
          concreteSlot(m1.id, 0, s[3]),
          concreteSlot(m1.id, 1, s[4]),
          concreteSlot(sf1.id, 0, s[0]),
          dependencySlot(sf1.id, 1, "Winner M1", m1.id),
          concreteSlot(sf2.id, 0, s[1]),
          concreteSlot(sf2.id, 1, s[2]),
          ...tail.teams,
        ],
      };
    }
    case "top-6": {
      const m1 = matchup(params, "Match 1", "play-in");
      const m2 = matchup(params, "Match 2", "play-in");
      return {
        matchups: [m1, m2, ...tail.matchups],
        teams: [
          concreteSlot(m1.id, 0, s[3]),
          concreteSlot(m1.id, 1, s[4]),
          concreteSlot(m2.id, 0, s[2]),
          concreteSlot(m2.id, 1, s[5]),
          concreteSlot(sf1.id, 0, s[0]),
          dependencySlot(sf1.id, 1, "Winner M1", m1.id),
          concreteSlot(sf2.id, 0, s[1]),
          dependencySlot(sf2.id, 1, "Winner M2", m2.id),
          ...tail.teams,
        ],
      };
    }
    case "top-8": {
      const pairs: [Seed, Seed][] = [
        [s[0], s[7]],
        [s[3], s[4]],
        [s[1], s[6]],
        [s[2], s[5]],
      ];
      const qfs = pairs.map((_, index) =>
        matchup(params, `QF ${index + 1}`, "quarter-final"),
      );
      return {
        matchups: [...qfs, ...tail.matchups],
        teams: [
          ...pairs.flatMap(([top, bottom], index) => [
            concreteSlot(qfs[index].id, 0, top),
            concreteSlot(qfs[index].id, 1, bottom),
          ]),
          dependencySlot(sf1.id, 0, "Winner QF 1", qfs[0].id),
          dependencySlot(sf1.id, 1, "Winner QF 2", qfs[1].id),
          dependencySlot(sf2.id, 0, "Winner QF 3", qfs[2].id),
          dependencySlot(sf2.id, 1, "Winner QF 4", qfs[3].id),
          ...tail.teams,
        ],
      };
    }
  }
}

function buildSeeds(groupName: string, teams: TeamStanding[], count: number): Seed[] {
  return teams.slice(0, count).map((team, index) => ({
    teamId: team.teamId,
    label: `${groupName}${index + 1}`,
    rank: index + 1,
    groupName,
  }));
}

function buildTopFourTemplate(
  params: { seasonId: string; categoryId: string },
  groupA: { name: string; teams: TeamStanding[] },
  groupB: { name: string; teams: TeamStanding[] },
): PlayoffTemplate {
  const a = buildSeeds(groupA.name, groupA.teams, 4);
  const b = buildSeeds(groupB.name, groupB.teams, 4);
  const qf1 = matchup(params, "QF 1", "quarter-final");
  const qf2 = matchup(params, "QF 2", "quarter-final");
  const qf3 = matchup(params, "QF 3", "quarter-final");
  const qf4 = matchup(params, "QF 4", "quarter-final");
  const sf1 = matchup(params, "Semifinal 1", "semifinal");
  const sf2 = matchup(params, "Semifinal 2", "semifinal");
  const thirdPlace = matchup(params, "Tercer Lugar", "third-place");
  const final = matchup(params, "Final", "final");

  return {
    matchups: [qf1, qf2, qf3, qf4, sf1, sf2, thirdPlace, final],
    teams: [
      concreteSlot(qf1.id, 0, a[0]),
      concreteSlot(qf1.id, 1, b[3]),
      concreteSlot(qf2.id, 0, b[1]),
      concreteSlot(qf2.id, 1, a[2]),
      concreteSlot(qf3.id, 0, a[1]),
      concreteSlot(qf3.id, 1, b[2]),
      concreteSlot(qf4.id, 0, b[0]),
      concreteSlot(qf4.id, 1, a[3]),
      dependencySlot(sf1.id, 0, "Winner QF 1", qf1.id),
      dependencySlot(sf1.id, 1, "Winner QF 2", qf2.id),
      dependencySlot(sf2.id, 0, "Winner QF 3", qf3.id),
      dependencySlot(sf2.id, 1, "Winner QF 4", qf4.id),
      dependencySlot(thirdPlace.id, 0, "Loser Semifinal 1", sf1.id, "loser"),
      dependencySlot(thirdPlace.id, 1, "Loser Semifinal 2", sf2.id, "loser"),
      dependencySlot(final.id, 0, "Winner Semifinal 1", sf1.id),
      dependencySlot(final.id, 1, "Winner Semifinal 2", sf2.id),
    ],
  };
}

function buildTopFiveTemplate(
  params: { seasonId: string; categoryId: string },
  groupA: { name: string; teams: TeamStanding[] },
  groupB: { name: string; teams: TeamStanding[] },
): PlayoffTemplate {
  const a = buildSeeds(groupA.name, groupA.teams, 5);
  const b = buildSeeds(groupB.name, groupB.teams, 5);
  const m1 = matchup(params, "Match 1", "play-in");
  const m2 = matchup(params, "Match 2", "play-in");
  const qf1 = matchup(params, "QF 1", "quarter-final");
  const qf2 = matchup(params, "QF 2", "quarter-final");
  const qf3 = matchup(params, "QF 3", "quarter-final");
  const qf4 = matchup(params, "QF 4", "quarter-final");
  const sf1 = matchup(params, "Semifinal 1", "semifinal");
  const sf2 = matchup(params, "Semifinal 2", "semifinal");
  const thirdPlace = matchup(params, "Tercer Lugar", "third-place");
  const final = matchup(params, "Final", "final");

  return {
    matchups: [m1, m2, qf1, qf2, qf3, qf4, sf1, sf2, thirdPlace, final],
    teams: [
      concreteSlot(m1.id, 0, a[3]),
      concreteSlot(m1.id, 1, b[4]),
      concreteSlot(m2.id, 0, b[3]),
      concreteSlot(m2.id, 1, a[4]),
      concreteSlot(qf1.id, 0, a[0]),
      dependencySlot(qf1.id, 1, "Winner M1", m1.id),
      concreteSlot(qf2.id, 0, b[1]),
      concreteSlot(qf2.id, 1, a[2]),
      dependencySlot(qf3.id, 0, "Winner M2", m2.id),
      concreteSlot(qf3.id, 1, b[0]),
      concreteSlot(qf4.id, 0, a[1]),
      concreteSlot(qf4.id, 1, b[2]),
      dependencySlot(sf1.id, 0, "Winner QF 1", qf1.id),
      dependencySlot(sf1.id, 1, "Winner QF 2", qf2.id),
      dependencySlot(sf2.id, 0, "Winner QF 3", qf3.id),
      dependencySlot(sf2.id, 1, "Winner QF 4", qf4.id),
      dependencySlot(thirdPlace.id, 0, "Loser Semifinal 1", sf1.id, "loser"),
      dependencySlot(thirdPlace.id, 1, "Loser Semifinal 2", sf2.id, "loser"),
      dependencySlot(final.id, 0, "Winner Semifinal 1", sf1.id),
      dependencySlot(final.id, 1, "Winner Semifinal 2", sf2.id),
    ],
  };
}

// Seeds 1-2 of each group get byes to the quarterfinals; seeds 3-6 play in.
// Quarterfinals keep the Top 4 cross-group shape (A1 v B4, B2 v A3, ...)
// with each 3/4 seed replaced by the winner of its play-in.
function buildTopSixTemplate(
  params: { seasonId: string; categoryId: string },
  groupA: { name: string; teams: TeamStanding[] },
  groupB: { name: string; teams: TeamStanding[] },
): PlayoffTemplate {
  const a = buildSeeds(groupA.name, groupA.teams, 6);
  const b = buildSeeds(groupB.name, groupB.teams, 6);
  const m1 = matchup(params, "Match 1", "play-in");
  const m2 = matchup(params, "Match 2", "play-in");
  const m3 = matchup(params, "Match 3", "play-in");
  const m4 = matchup(params, "Match 4", "play-in");
  const qf1 = matchup(params, "QF 1", "quarter-final");
  const qf2 = matchup(params, "QF 2", "quarter-final");
  const qf3 = matchup(params, "QF 3", "quarter-final");
  const qf4 = matchup(params, "QF 4", "quarter-final");
  const sf1 = matchup(params, "Semifinal 1", "semifinal");
  const sf2 = matchup(params, "Semifinal 2", "semifinal");
  const thirdPlace = matchup(params, "Tercer Lugar", "third-place");
  const final = matchup(params, "Final", "final");

  return {
    matchups: [m1, m2, m3, m4, qf1, qf2, qf3, qf4, sf1, sf2, thirdPlace, final],
    teams: [
      concreteSlot(m1.id, 0, b[3]),
      concreteSlot(m1.id, 1, a[4]),
      concreteSlot(m2.id, 0, a[2]),
      concreteSlot(m2.id, 1, b[5]),
      concreteSlot(m3.id, 0, b[2]),
      concreteSlot(m3.id, 1, a[5]),
      concreteSlot(m4.id, 0, a[3]),
      concreteSlot(m4.id, 1, b[4]),
      concreteSlot(qf1.id, 0, a[0]),
      dependencySlot(qf1.id, 1, "Winner M1", m1.id),
      concreteSlot(qf2.id, 0, b[1]),
      dependencySlot(qf2.id, 1, "Winner M2", m2.id),
      concreteSlot(qf3.id, 0, a[1]),
      dependencySlot(qf3.id, 1, "Winner M3", m3.id),
      concreteSlot(qf4.id, 0, b[0]),
      dependencySlot(qf4.id, 1, "Winner M4", m4.id),
      dependencySlot(sf1.id, 0, "Winner QF 1", qf1.id),
      dependencySlot(sf1.id, 1, "Winner QF 2", qf2.id),
      dependencySlot(sf2.id, 0, "Winner QF 3", qf3.id),
      dependencySlot(sf2.id, 1, "Winner QF 4", qf4.id),
      dependencySlot(thirdPlace.id, 0, "Loser Semifinal 1", sf1.id, "loser"),
      dependencySlot(thirdPlace.id, 1, "Loser Semifinal 2", sf2.id, "loser"),
      dependencySlot(final.id, 0, "Winner Semifinal 1", sf1.id),
      dependencySlot(final.id, 1, "Winner Semifinal 2", sf2.id),
    ],
  };
}

// Full 16-team bracket, every round-of-16 game crosses groups (A1 v B8, ...).
// Group winners land in opposite halves and can only meet in the final.
function buildTopEightTemplate(
  params: { seasonId: string; categoryId: string },
  groupA: { name: string; teams: TeamStanding[] },
  groupB: { name: string; teams: TeamStanding[] },
): PlayoffTemplate {
  const a = buildSeeds(groupA.name, groupA.teams, 8);
  const b = buildSeeds(groupB.name, groupB.teams, 8);
  const pairs: [Seed, Seed][] = [
    [a[0], b[7]],
    [b[3], a[4]],
    [b[1], a[6]],
    [a[2], b[5]],
    [b[0], a[7]],
    [a[3], b[4]],
    [a[1], b[6]],
    [b[2], a[5]],
  ];
  const r16 = pairs.map((_, index) =>
    matchup(params, `Octavos ${index + 1}`, "round-of-16"),
  );
  const qfs = [1, 2, 3, 4].map((n) => matchup(params, `QF ${n}`, "quarter-final"));
  const sf1 = matchup(params, "Semifinal 1", "semifinal");
  const sf2 = matchup(params, "Semifinal 2", "semifinal");
  const thirdPlace = matchup(params, "Tercer Lugar", "third-place");
  const final = matchup(params, "Final", "final");

  return {
    matchups: [...r16, ...qfs, sf1, sf2, thirdPlace, final],
    teams: [
      ...pairs.flatMap(([top, bottom], index) => [
        concreteSlot(r16[index].id, 0, top),
        concreteSlot(r16[index].id, 1, bottom),
      ]),
      ...qfs.flatMap((qf, index) => [
        dependencySlot(qf.id, 0, `Winner Octavos ${index * 2 + 1}`, r16[index * 2].id),
        dependencySlot(
          qf.id,
          1,
          `Winner Octavos ${index * 2 + 2}`,
          r16[index * 2 + 1].id,
        ),
      ]),
      dependencySlot(sf1.id, 0, "Winner QF 1", qfs[0].id),
      dependencySlot(sf1.id, 1, "Winner QF 2", qfs[1].id),
      dependencySlot(sf2.id, 0, "Winner QF 3", qfs[2].id),
      dependencySlot(sf2.id, 1, "Winner QF 4", qfs[3].id),
      dependencySlot(thirdPlace.id, 0, "Loser Semifinal 1", sf1.id, "loser"),
      dependencySlot(thirdPlace.id, 1, "Loser Semifinal 2", sf2.id, "loser"),
      dependencySlot(final.id, 0, "Winner Semifinal 1", sf1.id),
      dependencySlot(final.id, 1, "Winner Semifinal 2", sf2.id),
    ],
  };
}

function matchup(
  params: { seasonId: string; categoryId: string },
  label: string,
  round: string,
  bestOf = 3,
): GeneratedMatchup {
  return {
    id: uuidv4(),
    seasonId: params.seasonId,
    categoryId: params.categoryId,
    label,
    round,
    bestOf,
    duration: 60,
  };
}

function concreteSlot(
  matchupId: string,
  slotIndex: number,
  seed: Seed,
): GeneratedMatchupTeam {
  return {
    id: uuidv4(),
    matchupId,
    slotIndex,
    teamId: seed.teamId,
    label: seed.label,
    dependsOn: null,
    dependencyType: "winner",
  };
}

function dependencySlot(
  matchupId: string,
  slotIndex: number,
  label: string,
  dependsOn: string,
  dependencyType: PlayoffDependencyType = "winner",
): GeneratedMatchupTeam {
  return {
    id: uuidv4(),
    matchupId,
    slotIndex,
    teamId: null,
    label,
    dependsOn,
    dependencyType,
  };
}
