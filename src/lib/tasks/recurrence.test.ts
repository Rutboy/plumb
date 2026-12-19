import { afterEach, describe, expect, it, vi } from "vitest";
import { parseDateKey, type DateKey } from "@/lib/date";
import {
  activeRecurrenceDates,
  describeTaskRecurrence,
  nextRecurrenceDate,
  parseTaskRecurrence,
  recurrenceDates,
  recurrenceOccurrenceKey,
  taskRecurrenceSchema,
  type TaskRecurrence,
} from "@/lib/tasks/recurrence";

const originalTimezone = process.env.TZ;
afterEach(() => {
  process.env.TZ = originalTimezone;
});

function rule(unit: TaskRecurrence["unit"], startDate = "2026-10-05", interval = 1): TaskRecurrence {
  return parseTaskRecurrence({ version: 1, unit, interval, startDate });
}

const date = (value: string): DateKey => parseDateKey(value);

describe("anchored task recurrence", () => {
  it("validates a bounded expansion rule once while retaining public input validation", () => {
    const recurrence = rule("DAY", "2026-11-01"),
      validation = vi.spyOn(taskRecurrenceSchema, "parse");
    try {
      const dates = recurrenceDates(recurrence, date("2026-11-01"), date("2026-12-01"));
      expect(dates).toHaveLength(31);
      expect(dates[0]).toBe("2026-11-01");
      expect(dates.at(-1)).toBe("2026-12-01");
      expect(validation).toHaveBeenCalledTimes(1);
    } finally {
      validation.mockRestore();
    }
    expect(() => recurrenceDates({ ...recurrence, interval: 0 }, date("2026-11-01"), date("2026-12-01"))).toThrow();
    expect(() => nextRecurrenceDate(recurrence, "2026-02-30" as DateKey)).toThrow();
  });
  it.each([
    ["DAY", "2026-10-05", "2026-10-06"],
    ["WEEK", "2026-10-05", "2026-10-12"],
    ["WEEKDAY", "2026-10-09", "2026-10-12"],
    ["MONTH", "2026-10-05", "2026-11-05"],
    ["YEAR", "2026-10-05", "2027-10-05"],
  ] as const)("calculates next %s occurrence", (unit, start, expected) => {
    expect(nextRecurrenceDate(rule(unit, start), date(start))).toBe(expected);
  });

  it.each([
    ["DAY", 3, "2026-10-08"],
    ["WEEK", 2, "2026-10-19"],
    ["MONTH", 3, "2027-01-05"],
  ] as const)("supports every N %s units", (unit, interval, expected) => {
    expect(nextRecurrenceDate(rule(unit, "2026-10-05", interval), date("2026-10-05"))).toBe(expected);
  });

  it("includes today only when inclusive and does not start before series anchor", () => {
    const recurrence = rule("WEEK");
    expect(nextRecurrenceDate(recurrence, date("2026-10-05"), true)).toBe("2026-10-05");
    expect(nextRecurrenceDate(recurrence, date("2026-10-05"))).toBe("2026-10-12");
    expect(nextRecurrenceDate(recurrence, date("2026-01-01"))).toBe("2026-10-05");
    expect(recurrenceDates(recurrence, date("2026-10-05"), date("2026-10-19"))).toEqual([
      "2026-10-05",
      "2026-10-12",
      "2026-10-19",
    ]);
  });

  it("clamps short months without losing the original day anchor", () => {
    const recurrence = rule("MONTH", "2024-01-31");
    expect(recurrenceDates(recurrence, date("2024-01-31"), date("2024-05-31"))).toEqual([
      "2024-01-31",
      "2024-02-29",
      "2024-03-31",
      "2024-04-30",
      "2024-05-31",
    ]);
    expect(nextRecurrenceDate(recurrence, date("2024-02-29"))).toBe("2024-03-31");
    expect(nextRecurrenceDate(rule("MONTH", "2025-01-31"), date("2025-01-31"))).toBe("2025-02-28");
  });

  it("clamps leap-day yearly occurrences and returns to leap day later", () => {
    const recurrence = rule("YEAR", "2024-02-29");
    expect(recurrenceDates(recurrence, date("2024-02-29"), date("2028-02-29"))).toEqual([
      "2024-02-29",
      "2025-02-28",
      "2026-02-28",
      "2027-02-28",
      "2028-02-29",
    ]);
  });

  it("skips weekends including a weekend series anchor", () => {
    expect(recurrenceDates(rule("WEEKDAY", "2026-10-09"), date("2026-10-09"), date("2026-10-14"))).toEqual([
      "2026-10-09",
      "2026-10-12",
      "2026-10-13",
      "2026-10-14",
    ]);
    expect(nextRecurrenceDate(rule("WEEKDAY", "2026-10-10"), date("2026-10-01"))).toBe("2026-10-12");
  });

  it.each(["Pacific/Kiritimati", "Europe/Moscow", "America/Los_Angeles", "Pacific/Apia"])(
    "keeps civil date boundaries in %s",
    (timezone) => {
      process.env.TZ = timezone;
      expect(nextRecurrenceDate(rule("DAY", "2026-12-31"), date("2026-12-31"))).toBe("2027-01-01");
      expect(nextRecurrenceDate(rule("DAY", "2024-02-28"), date("2024-02-28"))).toBe("2024-02-29");
      expect(nextRecurrenceDate(rule("DAY", "2011-12-29"), date("2011-12-29"))).toBe("2011-12-30");
      expect(nextRecurrenceDate(rule("DAY", "2011-12-29"), date("2011-12-30"))).toBe("2011-12-31");
    },
  );

  it("jumps to a remote requested range without materializing earlier years", () => {
    expect(recurrenceDates(rule("DAY", "0001-01-01"), date("9999-12-29"), date("9999-12-31"))).toEqual([
      "9999-12-29",
      "9999-12-30",
      "9999-12-31",
    ]);
    expect(recurrenceDates(rule("MONTH", "2020-01-31"), date("2026-10-01"), date("2026-12-31"))).toEqual([
      "2026-10-31",
      "2026-11-30",
      "2026-12-31",
    ]);
  });

  it("bounds expansion and validates inputs", () => {
    expect(() => recurrenceDates(rule("DAY"), date("2026-10-05"), date("2026-10-10"), 3)).toThrow("limit");
    expect(() => recurrenceDates(rule("DAY"), date("2026-10-05"), date("2026-10-10"), 0)).toThrow("invalid");
    expect(recurrenceDates(rule("DAY"), date("2026-10-10"), date("2026-10-05"))).toEqual([]);
    expect(() => rule("DAY", "2025-02-29")).toThrow();
    expect(() => rule("DAY", "2026-10-05", 0)).toThrow();
    expect(() => rule("WEEKDAY", "2026-10-05", 2)).toThrow();
    expect(() => parseTaskRecurrence({ version: 2, unit: "DAY", interval: 1, startDate: "2026-10-05" })).toThrow();
  });

  it("closes/cancels single occurrences without changing the series or future occurrences", () => {
    const recurrence = rule("DAY");
    const snapshot = structuredClone(recurrence);
    const exceptions = [
      { date: date("2026-10-05"), status: "DONE" },
      { date: date("2026-10-06"), status: "CANCELED" },
    ] as const;
    expect(activeRecurrenceDates(recurrence, date("2026-10-05"), date("2026-10-08"), exceptions)).toEqual([
      "2026-10-07",
      "2026-10-08",
    ]);
    expect(recurrence).toEqual(snapshot);
    expect(
      activeRecurrenceDates(recurrence, date("2026-10-05"), date("2026-10-06"), [
        { date: date("2026-10-05"), status: "OPEN" },
      ]),
    ).toEqual(["2026-10-05", "2026-10-06"]);
    expect(recurrenceOccurrenceKey("series-id", date("2026-10-05"))).toBe("series-id:2026-10-05");
  });

  it("describes recurrence in Russian", () => {
    expect(describeTaskRecurrence(rule("DAY"))).toBe("Каждый день");
    expect(describeTaskRecurrence(rule("WEEKDAY"))).toBe("По будням");
    expect(describeTaskRecurrence(rule("WEEK", "2026-10-05", 2))).toBe("Каждые 2 недели");
    expect(describeTaskRecurrence(rule("MONTH", "2026-10-05", 5))).toBe("Каждые 5 месяцев");
  });
});
