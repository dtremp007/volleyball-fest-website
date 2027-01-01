/** Every game night happens here; use it wherever "today" decides what to show. */
export const LEAGUE_TIME_ZONE = "America/Chihuahua";

/** Today's date in the league's time zone, so the server (UTC) and browsers agree. */
export function getLeagueToday(now: Date = new Date()): string {
  // en-CA formats as YYYY-MM-DD, matching the stored event dates.
  return now.toLocaleDateString("en-CA", { timeZone: LEAGUE_TIME_ZONE });
}
