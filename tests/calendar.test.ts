import { expect, it } from "vitest";
import { parseCalendarDocument, expandCalendarItem } from "../src/calendar-data";

function parseCalendar(source: string) {
  const doc = parseCalendarDocument(source, "UTC");
  return doc.items.flatMap((item) => expandCalendarItem(item, doc.timezones, "2026-12-01", "2027-01-01", "UTC"));
}

it("imports all-day recurrence with an exclusion and a moved exception", () => {
  const source = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VEVENT",
    "UID:local",
    "DTSTART;VALUE=DATE:20261201",
    "DTEND;VALUE=DATE:20261202",
    "RRULE:FREQ=DAILY;COUNT=4",
    "EXDATE;VALUE=DATE:20261202",
    "SUMMARY:Planning",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:local",
    "RECURRENCE-ID;VALUE=DATE:20261203",
    "DTSTART;VALUE=DATE:20261205",
    "DTEND;VALUE=DATE:20261206",
    "SUMMARY:Rescheduled",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  const events = parseCalendar(source);
  expect(events.map((event) => event.start).sort()).toEqual(["2026-12-01", "2026-12-04", "2026-12-05"]);
  expect(events.find((event) => event.title === "Rescheduled")).toMatchObject({
    allDay: true,
    end: "2026-12-06",
    sourceInstanceId: '["local","date:2026-12-03"]',
  });
});

it("converts named time zones without a remote timezone service", () => {
  const events = parseCalendar(
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "UID:zone",
      "DTSTART;TZID=Europe/Paris:20261218T100000",
      "DTEND;TZID=Europe/Paris:20261218T110000",
      "SUMMARY:Local",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n"),
  );
  expect(events[0].start).toBe("2026-12-18T09:00:00.000Z");
});
