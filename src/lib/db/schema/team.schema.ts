import { relations } from "drizzle-orm";
import {
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";
import { matchup } from "./schedule.schema";

export const seasonStateEnum = [
  "draft",
  "signup_open",
  "signup_closed",
  "active",
  "completed",
] as const;
export type SeasonState = (typeof seasonStateEnum)[number];

// Top N teams from each of two groups advance.
export const playoffFormatEnum = ["top-4", "top-5", "top-6", "top-8"] as const;
export type PlayoffFormat = (typeof playoffFormatEnum)[number];

export const season = sqliteTable("season", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  startDate: text("start_date").notNull(),
  endDate: text("end_date").notNull(),
  state: text("state").notNull().$type<SeasonState>().default("draft"),
});

export const category = sqliteTable("category", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull(),
  playoffFormat: text("playoff_format").notNull().$type<PlayoffFormat>().default("top-4"),
  color: text("color").notNull().default("#374151"),
  sortOrder: integer("sort_order").notNull().default(0),
  meetingsPerPair: integer("meetings_per_pair").notNull().default(1),
});

export const group = sqliteTable("team_group", {
  id: text("id").primaryKey(),
  name: text("name").notNull(), // e.g., "A", "B", "C"
  seasonId: text("season_id")
    .notNull()
    .references(() => season.id, { onDelete: "cascade" }),
  categoryId: text("category_id")
    .notNull()
    .references(() => category.id, { onDelete: "cascade" }),
  gamesPerTeam: integer("games_per_team").notNull().default(0),
});

export const seasonTeam = sqliteTable(
  "season_team",
  {
    seasonId: text("season_id")
      .notNull()
      .references(() => season.id, { onDelete: "cascade" }),
    teamId: text("team_id")
      .notNull()
      .references(() => team.id, { onDelete: "cascade" }),
    groupId: text("group_id").references(() => group.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    logoUrl: text("logo_url").notNull(),
    categoryId: text("category_id").references(() => category.id, {
      onDelete: "cascade",
    }),
    captainName: text("captain_name").notNull(),
    captainPhone: text("captain_phone").notNull(),
    coCaptainName: text("co_captain_name").notNull(),
    coCaptainPhone: text("co_captain_phone").notNull(),
    unavailableDates: text("unavailable_dates").notNull(),
    comingFrom: text("coming_from").notNull(),
    isFarAway: integer("is_far_away").notNull().default(0),
    hasPaid: integer("has_paid").notNull().default(0),
    notes: text("notes"),
  },
  (t) => [primaryKey({ columns: [t.seasonId, t.teamId] })],
);

export const team = sqliteTable("team", {
  id: text("id").primaryKey(),
});

export const player = sqliteTable(
  "player",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    jerseyNumber: text("jersey_number").notNull(),
    positionId: text("position_id").references(() => position.id, {
      onDelete: "cascade",
    }),
    teamId: text("team_id").notNull(),
    seasonId: text("season_id").notNull(),
  },
  (t) => [
    foreignKey({
      columns: [t.seasonId, t.teamId],
      foreignColumns: [seasonTeam.seasonId, seasonTeam.teamId],
    }).onDelete("cascade"),
    index("player_seasonId_teamId_idx").on(t.seasonId, t.teamId),
  ],
);

export const position = sqliteTable("position", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
});

export const points = sqliteTable(
  "points",
  {
    teamId: text("team_id")
      .notNull()
      .references(() => team.id, { onDelete: "cascade" }),
    seasonId: text("season_id")
      .notNull()
      .references(() => season.id, { onDelete: "cascade" }),
    matchupId: text("matchup_id")
      .notNull()
      .references(() => matchup.id, { onDelete: "cascade" }),
    set: integer("set").notNull().default(1),
    points: integer("points").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.matchupId, t.teamId, t.set] }),
    index("points_seasonId_idx").on(t.seasonId),
  ],
);

// Relations

export const groupRelations = relations(group, ({ one, many }) => ({
  season: one(season, {
    fields: [group.seasonId],
    references: [season.id],
  }),
  category: one(category, {
    fields: [group.categoryId],
    references: [category.id],
  }),
  seasonTeams: many(seasonTeam),
}));

export const seasonTeamRelations = relations(seasonTeam, ({ one }) => ({
  season: one(season, {
    fields: [seasonTeam.seasonId],
    references: [season.id],
  }),
  team: one(team, {
    fields: [seasonTeam.teamId],
    references: [team.id],
  }),
  group: one(group, {
    fields: [seasonTeam.groupId],
    references: [group.id],
  }),
  category: one(category, {
    fields: [seasonTeam.categoryId],
    references: [category.id],
  }),
}));

export const teamRelations = relations(team, ({ many }) => ({
  seasonTeams: many(seasonTeam),
  players: many(player),
}));

export const categoryRelations = relations(category, ({ many }) => ({
  teams: many(team),
  groups: many(group),
}));

export const positionRelations = relations(position, ({ many }) => ({
  players: many(player),
}));

export const playerRelations = relations(player, ({ one }) => ({
  position: one(position, {
    fields: [player.positionId],
    references: [position.id],
  }),
  team: one(team, {
    fields: [player.teamId],
    references: [team.id],
  }),
  seasonTeam: one(seasonTeam, {
    fields: [player.seasonId, player.teamId],
    references: [seasonTeam.seasonId, seasonTeam.teamId],
  }),
}));

export const pointsRelations = relations(points, ({ one }) => ({
  team: one(team, {
    fields: [points.teamId],
    references: [team.id],
  }),
  matchup: one(matchup, {
    fields: [points.matchupId],
    references: [matchup.id],
  }),
  season: one(season, {
    fields: [points.seasonId],
    references: [season.id],
  }),
}));
