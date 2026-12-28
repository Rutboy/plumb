import { timeZoneSchema } from "@/lib/calendar/validation";
import { calendarTimeOffset } from "@/lib/calendar/timezone";
import { addCalendarDaysToDateKey, calendarDayDifference, parseDateKey, type DateKey } from "@/lib/date";
import { meetingTimeSchema, type MeetingTime } from "./contract";

export function meetingInstant(date: DateKey, time: string, zone: string, strict = false): Date {
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  const wall = new Date(0);
  wall.setUTCFullYear(year, month - 1, day);
  wall.setUTCHours(hour, minute, 0, 0);
  const offset = calendarTimeOffset(zone, strict)({ year, month, day, hour, minute, second: 0 });
  return new Date(wall.getTime() - offset * 1000);
}

export function meetingInterval(raw: MeetingTime, strict = false) {
  const input = meetingTimeSchema.parse({
    date: raw.date,
    startTime: raw.startTime,
    endDate: raw.endDate,
    endTime: raw.endTime,
    timeZone: raw.timeZone,
    allDay: raw.allDay,
  });
  const startAt = meetingInstant(
    input.date,
    input.allDay ? "00:00" : input.startTime,
    input.timeZone,
    strict && !input.allDay,
  );
  const endAt = meetingInstant(
    input.endDate,
    input.allDay ? "00:00" : input.endTime,
    input.timeZone,
    strict && !input.allDay,
  );
  if (
    (input.allDay ? input.endDate <= input.date : endAt <= startAt) ||
    calendarDayDifference(input.date, input.endDate) > 31
  ) {
    throw new MeetingError("Завершение должно быть позже начала; длительность — не больше 31 дня.", 400);
  }
  return {
    startAt,
    endAt,
    allDayStart: input.allDay ? input.date : null,
    allDayEnd: input.allDay ? input.endDate : null,
  };
}

export class MeetingError extends Error {
  constructor(
    message: string,
    readonly status = 409,
  ) {
    super(message);
  }
}

declare const nativeOffsetAt: ((name: string, at: number) => number) | undefined;
export function meetingWallTime(instant: Date, timeZone: string) {
  if (typeof nativeOffsetAt === "function") {
    const at = instant.getTime();
    const local = new Date(at + nativeOffsetAt(timeZone, at) * 1000).toISOString();
    return { date: parseDateKey(local.slice(0, 10)), time: local.slice(11, 16) };
  }
  const parts = new Intl.DateTimeFormat("en", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(instant);
  const get = (name: string) => parts.find((part) => part.type === name)!.value;
  return {
    date: parseDateKey(`${get("year").padStart(4, "0")}-${get("month")}-${get("day")}`),
    time: `${get("hour")}:${get("minute")}`,
  };
}

export function meetingNoteTitle(title: string, start: Date, timeZone: string, allDayStart?: string | null) {
  const wall = meetingWallTime(
    start,
    timeZoneSchema.safeParse(timeZone).data ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
  const suffix = ` — ${(allDayStart ?? wall.date).split("-").reverse().join(".")}${allDayStart ? "" : ` ${wall.time}`}`;
  return `${title.slice(0, 200 - suffix.length)}${suffix}`;
}

export function meetingOccurrenceInterval(
  slot: DateKey,
  series: { startTime: string; endTime: string; endDayOffset: number; timeZone: string; allDay?: boolean },
) {
  const startAt = meetingInstant(slot, series.startTime, series.timeZone);
  let endAt = meetingInstant(addCalendarDaysToDateKey(slot, series.endDayOffset), series.endTime, series.timeZone);
  // A spring-forward gap can shift the start past the nominal end. Keep the
  // original positive wall duration instead of emitting an inverted interval.
  if (!series.allDay && endAt <= startAt) {
    const minutes = (time: string) => {
      const [hour, minute] = time.split(":").map(Number);
      return hour * 60 + minute;
    };
    const duration = series.endDayOffset * 1440 + minutes(series.endTime) - minutes(series.startTime);
    endAt = new Date(startAt.getTime() + duration * 60_000);
  }
  return { startAt, endAt };
}
