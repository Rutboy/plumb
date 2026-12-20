import { describe, expect, it } from "vitest";
import { parseDateKey } from "@/lib/date";
import { meetingCreateSchema } from "./contract";
import { meetingInstant, meetingInterval, meetingNoteTitle, meetingOccurrenceInterval } from "./time";

describe("meeting civil time boundaries", () => {
  it("keeps local time through DST and disambiguates a fold consistently with calendars", () => {
    expect(meetingInstant(parseDateKey("2026-03-28"), "09:00", "Europe/Berlin").toISOString()).toBe(
      "2026-03-28T08:00:00.000Z",
    );
    expect(meetingInstant(parseDateKey("2026-03-29"), "09:00", "Europe/Berlin").toISOString()).toBe(
      "2026-03-29T07:00:00.000Z",
    );
    expect(meetingInstant(parseDateKey("2026-10-25"), "02:30", "Europe/Berlin").toISOString()).toBe(
      "2026-10-25T00:30:00.000Z",
    );
    expect(meetingInstant(parseDateKey("2026-03-29"), "02:30", "Europe/Berlin").toISOString()).toBe(
      "2026-03-29T01:30:00.000Z",
    );
  });
  it("validates actual instants, including backwards DST wall times and overnight intervals", () => {
    const input = {
      date: parseDateKey("2026-12-31"),
      startTime: "23:45",
      endDate: parseDateKey("2027-01-01"),
      endTime: "00:15",
      timeZone: "Europe/Moscow",
    };
    const interval = meetingInterval(input);
    expect(interval.endAt.getTime() - interval.startAt.getTime()).toBe(30 * 60_000);
    expect(() => meetingInterval({ ...input, endDate: input.date })).toThrow("Завершение");
    expect(() =>
      meetingInterval({
        ...input,
        date: parseDateKey("2026-03-29"),
        endDate: parseDateKey("2026-03-29"),
        startTime: "02:30",
        endTime: "03:00",
        timeZone: "Europe/Berlin",
      }),
    ).toThrow();
  });
  it("uses portable metadata for the standard note title within the existing title limit", () => {
    expect(meetingNoteTitle("Планирование спринта", new Date("2026-10-27T11:00:00Z"), "Europe/Moscow")).toBe(
      "Планирование спринта — 27.10.2026 14:00",
    );
    expect(meetingNoteTitle("я".repeat(200), new Date("2026-10-27T11:00:00Z"), "Europe/Moscow")).toHaveLength(200);
  });
  it("preserves a positive recurring duration when a DST gap shifts its nominal start past the end", () => {
    const interval = meetingOccurrenceInterval(parseDateKey("2026-03-29"), {
      startTime: "02:30",
      endTime: "03:00",
      endDayOffset: 0,
      timeZone: "Europe/Berlin",
    });
    expect(interval.startAt.toISOString()).toBe("2026-03-29T01:30:00.000Z");
    expect(interval.endAt.getTime() - interval.startAt.getTime()).toBe(30 * 60_000);
  });
  it("rejects invalid dates, timezones, titles and request IDs at the boundary", () => {
    expect(
      meetingCreateSchema.safeParse({
        requestId: "not-a-uuid",
        title: " ",
        date: "2026-02-30",
        startTime: "25:00",
        endDate: "2026-03-01",
        endTime: "09:00",
        timeZone: "unknown",
      }).success,
    ).toBe(false);
  });
  it("keeps all-day civil dates and exclusive end across DST", () => {
    const input = {
      date: parseDateKey("2026-03-29"),
      endDate: parseDateKey("2026-03-30"),
      startTime: "10:00",
      endTime: "10:00",
      timeZone: "Europe/Berlin",
      allDay: true,
    };
    expect(
      meetingCreateSchema.safeParse({ ...input, requestId: "10000000-0000-4000-8000-000000000001", title: "Выходной" })
        .success,
    ).toBe(true);
    expect(meetingInterval(input)).toMatchObject({
      allDayStart: "2026-03-29",
      allDayEnd: "2026-03-30",
      startAt: new Date("2026-03-28T23:00:00Z"),
      endAt: new Date("2026-03-29T22:00:00Z"),
    });
    expect(() => meetingInterval({ ...input, endDate: input.date })).toThrow();
  });
  it("preserves an all-day civil date even when that day has no instant in its zone", () => {
    const input = {
      date: parseDateKey("2011-12-30"),
      endDate: parseDateKey("2011-12-31"),
      startTime: "00:00",
      endTime: "00:00",
      timeZone: "Pacific/Apia",
      allDay: true,
    };
    const interval = meetingInterval(input);
    expect(interval).toMatchObject({ allDayStart: "2011-12-30", allDayEnd: "2011-12-31" });
    expect(+interval.endAt).toBe(+interval.startAt);
    expect(meetingNoteTitle("День", interval.startAt, input.timeZone, input.date)).toBe("День — 30.12.2011");
  });
});
