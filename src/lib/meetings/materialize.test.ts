import { it, expect } from "vitest";
import { expandMeetings } from "./materialize";
import { parseDateKey as date } from "@/lib/date";
import type { Snapshot } from "@/model";

it("limits materialization to the requested interval, retaining moved or deleted slots", () => {
  const data: Snapshot = {
    notes: [],
    folders: [],
    references: [],
    calendars: [],
    events: [],
    series: [
      {
        id: "series",
        calendarId: "work",
        revision: 1,
        untilDate: null,
        definition: {
          rule: { version: 1, unit: "DAY", interval: 1, startDate: date("2026-03-27") },
          title: "Plan",
          allDay: false,
          endDayOffset: 0,
          startTime: "09:00",
          endTime: "09:30",
          timeZone: "Europe/Berlin",
        },
      },
    ],
    slots: [
      { seriesId: "series", slot: "2026-03-27", eventId: null },
      { seriesId: "series", slot: "2026-03-30", eventId: "moved" },
    ],
  };
  const rows = expandMeetings(data, date("2026-03-27"), date("2026-03-31"), "Europe/Berlin");
  expect(rows.map((r) => r.start)).toEqual(["2026-03-28T08:00:00.000Z", "2026-03-29T07:00:00.000Z"]);
});
