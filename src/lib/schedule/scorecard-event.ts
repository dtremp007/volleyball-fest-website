import { differenceInCalendarDays } from "date-fns";

import { getLeagueToday } from "~/lib/league-time";
import { formatEventDateForDisplay } from "~/lib/schedule/slot-times";

const DEFAULT_EVENT_RANGE_DAYS = 2;

/**
 * Defaults to the first event within two days of today unless the URL names a
 * known one. "Today" is the league's, so SSR and the browser pick the same event.
 */
export function selectScorecardEvent(
  schedule: { id: string; date: string }[],
  eventId: string | undefined,
  now: Date = new Date(),
) {
  const today = formatEventDateForDisplay(getLeagueToday(now));
  const nearbyEvent = schedule.find(
    (event) =>
      Math.abs(differenceInCalendarDays(formatEventDateForDisplay(event.date), today)) <=
      DEFAULT_EVENT_RANGE_DAYS,
  );

  const defaultEventId = nearbyEvent?.id ?? null;
  const selectedEventId = schedule.some((event) => event.id === eventId)
    ? eventId!
    : defaultEventId;

  return { defaultEventId, selectedEventId };
}
