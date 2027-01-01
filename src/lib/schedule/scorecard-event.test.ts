import { afterEach, describe, expect, it } from "vitest";

import { getLeagueToday } from "~/lib/league-time";
import { selectScorecardEvent } from "./scorecard-event";

// Monday 18:30 in Chihuahua (UTC-6), already Tuesday in UTC.
const MONDAY_EVENING = new Date("2026-03-10T00:30:00Z");

const schedule = [
  { id: "saturday", date: "2026-03-07 16:00" },
  { id: "wednesday", date: "2026-03-11 16:00" },
];

const originalTimeZone = process.env.TZ;

afterEach(() => {
  if (originalTimeZone === undefined) delete process.env.TZ;
  else process.env.TZ = originalTimeZone;
});

describe("getLeagueToday", () => {
  it("is still Monday in the league when UTC has moved on to Tuesday", () => {
    expect(getLeagueToday(MONDAY_EVENING)).toBe("2026-03-09");
  });

  it("changes at midnight in Chihuahua", () => {
    expect(getLeagueToday(new Date("2026-03-10T05:59:59Z"))).toBe("2026-03-09");
    expect(getLeagueToday(new Date("2026-03-10T06:00:00Z"))).toBe("2026-03-10");
  });
});

describe("selectScorecardEvent", () => {
  it.each(["UTC", "America/Chihuahua", "Asia/Tokyo"])(
    "picks the same default event when running in %s",
    (timeZone) => {
      process.env.TZ = timeZone;
      // A UTC "today" of Tuesday would put Saturday out of range and pick Wednesday.
      expect(selectScorecardEvent(schedule, undefined, MONDAY_EVENING)).toEqual({
        defaultEventId: "saturday",
        selectedEventId: "saturday",
      });
    },
  );

  it("prefers a known event from the URL and ignores unknown ones", () => {
    expect(
      selectScorecardEvent(schedule, "wednesday", MONDAY_EVENING).selectedEventId,
    ).toBe("wednesday");
    expect(selectScorecardEvent(schedule, "nope", MONDAY_EVENING).selectedEventId).toBe(
      "saturday",
    );
  });

  it("has no default when nothing is within two days", () => {
    const later = [
      { id: "later", date: "2026-03-12 16:00" },
      { id: "broken", date: "" },
    ];
    expect(selectScorecardEvent(later, undefined, MONDAY_EVENING)).toEqual({
      defaultEventId: null,
      selectedEventId: null,
    });
  });
});
