import { it, expect } from "vitest";
import { expandMeetings, eventsInPeriod } from "./materialize";
import { parseDateKey as date } from "@/lib/date";
import type { Snapshot } from "@/model";

it("filters the grid to overlapping events across a DST change and respects exclusive civil ends", () => {
  const event = (id: string, start: string, end: string, allDay = false) => ({
    id,
    start,
    end,
    allDay,
    calendarId: "work",
    title: id,
    description: "",
    location: "",
    noteId: null,
    importKey: null,
  });
  const events = [
    event("prev", "2026-03-28", "2026-03-29", true),
    event("long", "2026-03-27", "2026-03-31", true),
    event("overlap", "2026-03-28T22:00Z", "2026-03-28T23:10Z"),
    event("instant", "2026-03-28T23:00Z", "2026-03-28T23:00Z"),
    event("next", "2026-03-29T22:00Z", "2026-03-29T22:30Z"),
  ];
  expect(eventsInPeriod(events, { from: "2026-03-29", to: "2026-03-30" }, "Europe/Berlin").map((e) => e.id)).toEqual([
    "long",
    "overlap",
    "instant",
  ]);
});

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
