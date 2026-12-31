CREATE INDEX `playoff_matchup_seasonId_idx` ON `playoff_matchup` (`season_id`);--> statement-breakpoint
CREATE INDEX `playoff_matchup_eventId_idx` ON `playoff_matchup` (`event_id`);--> statement-breakpoint
CREATE INDEX `playoff_matchup_team_matchupId_idx` ON `playoff_matchup_team` (`matchup_id`);--> statement-breakpoint
CREATE INDEX `playoff_matchup_team_dependsOn_idx` ON `playoff_matchup_team` (`depends_on`);--> statement-breakpoint
CREATE INDEX `playoff_point_seasonId_idx` ON `playoff_point` (`season_id`);--> statement-breakpoint
CREATE INDEX `playoff_schedule_event_seasonId_idx` ON `playoff_schedule_event` (`season_id`);--> statement-breakpoint
CREATE INDEX `matchup_seasonId_idx` ON `matchup` (`season_id`);--> statement-breakpoint
CREATE INDEX `matchup_eventId_idx` ON `matchup` (`event_id`);--> statement-breakpoint
CREATE INDEX `schedule_event_seasonId_idx` ON `schedule_event` (`season_id`);--> statement-breakpoint
CREATE INDEX `player_seasonId_teamId_idx` ON `player` (`season_id`,`team_id`);--> statement-breakpoint
CREATE INDEX `points_seasonId_idx` ON `points` (`season_id`);