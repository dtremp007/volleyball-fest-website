CREATE INDEX IF NOT EXISTS `playoff_matchup_seasonId_idx` ON `playoff_matchup` (`season_id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `playoff_matchup_eventId_idx` ON `playoff_matchup` (`event_id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `playoff_matchup_team_matchupId_idx` ON `playoff_matchup_team` (`matchup_id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `playoff_matchup_team_dependsOn_idx` ON `playoff_matchup_team` (`depends_on`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `playoff_point_seasonId_idx` ON `playoff_point` (`season_id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `playoff_schedule_event_seasonId_idx` ON `playoff_schedule_event` (`season_id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `matchup_seasonId_idx` ON `matchup` (`season_id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `matchup_eventId_idx` ON `matchup` (`event_id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `schedule_event_seasonId_idx` ON `schedule_event` (`season_id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `player_seasonId_teamId_idx` ON `player` (`season_id`,`team_id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `points_seasonId_idx` ON `points` (`season_id`);