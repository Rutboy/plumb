import {
  endOfISOWeek,
  endOfMonth,
  format,
  getISOWeek,
  getISOWeeksInYear,
  getISOWeekYear,
  setISOWeek,
  setISOWeekYear,
  startOfISOWeek,
  startOfMonth,
} from "date-fns";
import { z } from "zod";
import { parseSpaceId, type JournalSpace } from "@/lib/space";

// This module ships to the browser. Keep Zod on its interpreter path so its
// optional code-generation probe does not violate the application's strict CSP.
z.config({ jitless: true });

export type DateKey = string & { readonly __dateKey: unique symbol };

function daysInCalendarMonth(year: number, month: number): number {
  const leap = year % 400 === 0 || (year % 4 === 0 && year % 100 !== 0);
  return [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0;
}

export const dateKeySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const [year, month, day] = value.split("-").map(Number);
    // Civil-date validation must not depend on the server/device zone (some
    // IANA zones have skipped a whole civil day). No instant is needed here.
    return year >= 1 && month >= 1 && month <= 12 && day >= 1 && day <= daysInCalendarMonth(year, month);
  }, "Некорректная календарная дата")
  .transform((value) => value as DateKey);

export function parseDateKey(value: string): DateKey {
  return dateKeySchema.parse(value);
}

export function dateKeyToLocalDate(value: DateKey): Date {
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  if (year < 100) date.setFullYear(year);
  return date;
}

/** Gregorian successor, independent of any timezone or skipped local day. */
export function nextDateKey(value: DateKey): DateKey {
  parseDateKey(value);
  let [year, month, day] = value.split("-").map(Number);
  if (++day > daysInCalendarMonth(year, month)) {
    day = 1;
    month += 1;
  }
  if (month > 12) {
    month = 1;
    year += 1;
  }
  return parseDateKey(
    `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
  );
}

/** Days since 0001-01-01 in the Gregorian calendar, without constructing an instant. */
function calendarDayNumber(value: DateKey): number {
  parseDateKey(value);
  const [year, month, day] = value.split("-").map(Number);
  const completedYears = year - 1;
  let days =
    365 * completedYears +
    Math.floor(completedYears / 4) -
    Math.floor(completedYears / 100) +
    Math.floor(completedYears / 400);
  for (let current = 1; current < month; current += 1) days += daysInCalendarMonth(year, current);
  return days + day - 1;
}

/** Signed calendar-day distance (`to - from`), including civil days skipped by a timezone. */
export function calendarDayDifference(from: DateKey, to: DateKey): number {
  return calendarDayNumber(to) - calendarDayNumber(from);
}

/** Monday=0 through Sunday=6, independent of the device/server timezone. */
export function calendarWeekday(value: DateKey): number {
  return calendarDayNumber(value) % 7;
}

/** Strictly future Monday, including a full week when the given day is Monday. */
export function nextMondayDateKey(value: DateKey): DateKey {
  return addCalendarDaysToDateKey(value, 7 - calendarWeekday(value));
}

export function addCalendarDaysToDateKey(value: DateKey, amount: number): DateKey {
  if (!Number.isSafeInteger(amount)) throw new Error("Calendar-day offset must be an integer");
  const target = calendarDayNumber(value) + amount;
  const maximum = calendarDayNumber(parseDateKey("9999-12-31"));
  if (target < 0 || target > maximum) throw new Error("Calendar date is outside the supported range");
  let lower = 1;
  let upper = 9999;
  while (lower < upper) {
    const middle = Math.ceil((lower + upper) / 2);
    const firstDay = calendarDayNumber(parseDateKey(`${String(middle).padStart(4, "0")}-01-01`));
    if (firstDay <= target) lower = middle;
    else upper = middle - 1;
  }
  const year = lower;
  let remaining = target - calendarDayNumber(parseDateKey(`${String(year).padStart(4, "0")}-01-01`));
  let month = 1;
  while (remaining >= daysInCalendarMonth(year, month)) {
    remaining -= daysInCalendarMonth(year, month);
    month += 1;
  }
  return parseDateKey(
    `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(remaining + 1).padStart(2, "0")}`,
  );
}

/** Clamp the authored day in short months; callers retain their original recurrence anchor. */
export function addCalendarMonthsToDateKey(value: DateKey, amount: number): DateKey {
  parseDateKey(value);
  if (!Number.isSafeInteger(amount)) throw new Error("Calendar-month offset must be an integer");
  const [sourceYear, sourceMonth, sourceDay] = value.split("-").map(Number);
  const total = (sourceYear - 1) * 12 + sourceMonth - 1 + amount;
  if (total < 0 || total >= 9999 * 12) throw new Error("Calendar date is outside the supported range");
  const year = Math.floor(total / 12) + 1;
  const month = (total % 12) + 1;
  const day = Math.min(sourceDay, daysInCalendarMonth(year, month));
  return parseDateKey(
    `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
  );
}

export function localDateToDateKey(value: Date): DateKey {
  return parseDateKey(format(value, "yyyy-MM-dd"));
}

/** Project an instant to the selected calendar zone without changing civil identity. */
export function dateKeyInTimeZone(value: Date, timeZone: string): DateKey {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(value);
  const part = (type: string) => parts.find((value) => value.type === type)!.value;
  return parseDateKey(`${part("year").padStart(4, "0")}-${part("month")}-${part("day")}`);
}

export function monthRange(value: Date | DateKey) {
  const date = typeof value === "string" ? dateKeyToLocalDate(value) : value;
  return {
    from: localDateToDateKey(startOfMonth(date)),
    to: localDateToDateKey(endOfMonth(date)),
  };
}

export function calendarMonthRange(value: Date | DateKey) {
  const date = typeof value === "string" ? dateKeyToLocalDate(value) : value;
  return {
    from: localDateToDateKey(startOfISOWeek(startOfMonth(date))),
    to: localDateToDateKey(endOfISOWeek(endOfMonth(date))),
  };
}

export function isoWeekRange(isoYear: number, week: number) {
  const weeksInYear = getISOWeeksInYear(new Date(isoYear, 6, 1));
  if (!Number.isInteger(isoYear) || !Number.isInteger(week) || week < 1 || week > weeksInYear) {
    throw new Error("Некорректная ISO-неделя");
  }
  const anchor = setISOWeek(setISOWeekYear(new Date(isoYear, 0, 4), isoYear), week);
  if (getISOWeekYear(anchor) !== isoYear || getISOWeek(anchor) !== week) {
    throw new Error("Некорректная ISO-неделя");
  }
  return {
    from: localDateToDateKey(startOfISOWeek(anchor)),
    to: localDateToDateKey(endOfISOWeek(anchor)),
  };
}

export function noteKey(date: DateKey): string {
  const [year, month] = date.split("-");
  return `notes/${year}/${month}/${date}.md`;
}

/**
 * System workspace entries intentionally retain the original logical key. This is
 * the compatibility boundary that keeps existing local and S3 Markdown
 * canonical without an eager object migration.
 */
export function journalNoteKey(space: JournalSpace, date: DateKey): string {
  const spaceId = parseSpaceId(space.id);
  if (space.isStorageRoot) return noteKey(date);
  const [year, month] = date.split("-");
  return `notes/spaces/${spaceId}/${year}/${month}/${date}.md`;
}

export function exportPath(date: DateKey): string {
  const [year, month] = date.split("-");
  return `${year}/${month}/${date}.md`;
}
