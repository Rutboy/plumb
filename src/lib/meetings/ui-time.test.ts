import { expect, it } from "vitest";
import { parseDateKey } from "@/lib/date";
import { defaultMeetingEnd, defaultMeetingStart, meetingUtcOffset } from "./ui-time";

it.each([
  ["06:12:00", "09:30", "2026-11-24", "10:00"],
  ["11:48:00", "15:00", "2026-11-24", "15:30"],
  ["16:30:00", "19:30", "2026-11-24", "20:00"],
  ["20:42:00", "00:00", "2026-11-25", "00:30"],
])("rounds %s in the calendar zone, including midnight", (utc, time, date, end) => {
  const zone = "Europe/Moscow";
  const start = defaultMeetingStart(parseDateKey("2026-11-24"), zone, new Date(`2026-11-24T${utc}Z`));
  expect(start).toEqual({ date, time });
  expect(defaultMeetingEnd(start.date, start.time, zone)).toEqual({ date, time: end });
});

it("normalizes a default in a DST gap and uses the offset of the viewed date", () => {
  const zone = "America/New_York";
  const date = parseDateKey("2026-03-08");
  expect(defaultMeetingStart(date, zone, new Date("2026-03-08T06:49:00Z"))).toEqual({ date, time: "03:00" });
  expect(defaultMeetingEnd(date, "01:45", zone)).toEqual({ date, time: "03:15" });
  expect(meetingUtcOffset(zone, parseDateKey("2026-01-01"))).toBe("UTC−5");
  expect(meetingUtcOffset(zone, date)).toBe("UTC−4");
  expect(meetingUtcOffset("Asia/Kolkata", date)).toBe("UTC+5:30");
  expect(meetingUtcOffset("UTC", date)).toBe("UTC+0");
});

it("skips the ambiguous half hour if the write contract would place it in the past", () => {
  const date = parseDateKey("2026-11-01");
  expect(defaultMeetingStart(date, "America/New_York", new Date("2026-11-01T06:15:00Z"))).toEqual({
    date,
    time: "02:00",
  });
});
