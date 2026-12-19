import { z } from "zod";
import {
  addCalendarDaysToDateKey,
  addCalendarMonthsToDateKey,
  calendarDayDifference,
  calendarWeekday,
  dateKeySchema,
  parseDateKey,
  type DateKey,
} from "@/lib/date";

/** Versioned rules leave room for future completion-relative and richer rules. */
export const taskRecurrenceSchema = z
  .object({
    version: z.literal(1),
    unit: z.enum(["DAY", "WEEK", "WEEKDAY", "MONTH", "YEAR"]),
    interval: z.number().int().min(1).max(365),
    startDate: dateKeySchema,
  })
  .strict()
  .refine((value) => value.unit !== "WEEKDAY" || value.interval === 1, {
    message: "Для повторения по будням интервал равен одному",
    path: ["interval"],
  });

export type TaskRecurrence = z.infer<typeof taskRecurrenceSchema>;

export interface TaskOccurrenceException {
  date: DateKey;
  status: "OPEN" | "DONE" | "CANCELED";
}

export function parseTaskRecurrence(value: unknown): TaskRecurrence {
  return taskRecurrenceSchema.parse(value);
}

function monthsBetween(from: DateKey, to: DateKey): number {
  // Month indexes do not involve a timestamp. The DateKeys are validated at the boundary.
  const [fromYear, fromMonth] = from.split("-").map(Number);
  const [toYear, toMonth] = to.split("-").map(Number);
  return (toYear - fromYear) * 12 + toMonth - fromMonth;
}

/** Next anchored occurrence after a calendar date; inclusive includes that day. */
export function nextRecurrenceDate(input: TaskRecurrence, after: DateKey, inclusive = false): DateKey {
  const rule = parseTaskRecurrence(input);
  parseDateKey(after);
  return nextValidatedRecurrenceDate(rule, after, inclusive);
}

/** Internal expansion reuses its validated, cloned rule. Public entry points
 * still validate untrusted input; calendar arithmetic keeps its own guards. */
function nextValidatedRecurrenceDate(rule: TaskRecurrence, after: DateKey, inclusive = false): DateKey {
  const lower = after < rule.startDate ? rule.startDate : inclusive ? after : addCalendarDaysToDateKey(after, 1);
  if (rule.unit === "WEEKDAY") {
    const weekday = calendarWeekday(lower);
    return weekday < 5 ? lower : addCalendarDaysToDateKey(lower, 7 - weekday);
  }
  if (rule.unit === "DAY" || rule.unit === "WEEK") {
    const days = rule.interval * (rule.unit === "WEEK" ? 7 : 1);
    const index = Math.max(0, Math.ceil(calendarDayDifference(rule.startDate, lower) / days));
    return addCalendarDaysToDateKey(rule.startDate, index * days);
  }
  const months = rule.interval * (rule.unit === "YEAR" ? 12 : 1);
  let index = Math.max(0, Math.floor(monthsBetween(rule.startDate, lower) / months));
  let candidate = addCalendarMonthsToDateKey(rule.startDate, index * months);
  if (candidate < lower) candidate = addCalendarMonthsToDateKey(rule.startDate, ++index * months);
  return candidate;
}

/** Finite, bounded expansion for a requested calendar window, never an infinite materialization. */
export function recurrenceDates(input: TaskRecurrence, from: DateKey, to: DateKey, limit = 366): DateKey[] {
  const rule = parseTaskRecurrence(input);
  parseDateKey(from);
  parseDateKey(to);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10_000) throw new Error("Occurrence limit is invalid");
  if (to < from) return [];
  const dates: DateKey[] = [];
  let current = nextValidatedRecurrenceDate(rule, from, true);
  while (current <= to) {
    if (dates.length === limit) throw new Error("Recurrence window exceeds occurrence limit");
    dates.push(current);
    if (current === "9999-12-31") break;
    current = nextValidatedRecurrenceDate(rule, current);
  }
  return dates;
}

/** Closing one occurrence changes only its exception, never the series rule. */
export function activeRecurrenceDates(
  rule: TaskRecurrence,
  from: DateKey,
  to: DateKey,
  exceptions: readonly TaskOccurrenceException[],
  limit = 366,
): DateKey[] {
  const closed = new Set(
    exceptions.filter((exception) => exception.status !== "OPEN").map((exception) => exception.date),
  );
  return recurrenceDates(rule, from, to, limit).filter((date) => !closed.has(date));
}

/** Stable occurrence identity: a series UUID plus its original calendar slot. */
export function recurrenceOccurrenceKey(seriesId: string, date: DateKey): string {
  parseDateKey(date);
  return `${seriesId}:${date}`;
}

export function describeTaskRecurrence(input: TaskRecurrence): string {
  const rule = parseTaskRecurrence(input);
  if (rule.unit === "WEEKDAY") return "По будням";
  if (rule.interval === 1)
    return {
      DAY: "Каждый день",
      WEEK: "Каждую неделю",
      MONTH: "Каждый месяц",
      YEAR: "Каждый год",
    }[rule.unit];
  const nouns = {
    DAY: ["день", "дня", "дней"],
    WEEK: ["неделю", "недели", "недель"],
    MONTH: ["месяц", "месяца", "месяцев"],
    YEAR: ["год", "года", "лет"],
  }[rule.unit];
  const ten = rule.interval % 10;
  const hundred = rule.interval % 100;
  const form = hundred >= 11 && hundred <= 14 ? 2 : ten === 1 ? 0 : ten >= 2 && ten <= 4 ? 1 : 2;
  return `Каждые ${rule.interval} ${nouns[form]}`;
}
