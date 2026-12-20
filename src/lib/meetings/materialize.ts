import { addCalendarDaysToDateKey, parseDateKey, type DateKey } from "@/lib/date";
import { calendarWindowRange } from "@/lib/calendar/day-range";
import { recurrenceDates, parseTaskRecurrence } from "@/lib/tasks/recurrence";
import { meetingOccurrenceInterval, meetingWallTime } from "./time";
import type { Snapshot, Occurrence } from "@/model";

export function expandMeetings(data: Snapshot, date: DateKey, end: DateKey, zone: string) {
  const rows: Occurrence[] = [];
  const series = data.series ?? [];
  if (!series.length) return rows;
  const range = calendarWindowRange(date, end, zone);
  const slots = new Set(data.slots?.map((s) => s.seriesId + ":" + s.slot));
  for (const record of series) {
    const item = { ...record.definition, id: record.id, untilDate: record.untilDate, enabled: !record.untilDate };
    const from = addCalendarDaysToDateKey(
      item.allDay ? date : meetingWallTime(new Date(range.timeMin), item.timeZone).date,
      -item.endDayOffset - 1,
    );
    const requestedEnd = item.allDay
      ? (end ?? addCalendarDaysToDateKey(date, 1))
      : meetingWallTime(new Date(range.timeMax), item.timeZone).date;
    const to =
      !item.enabled && item.untilDate && item.untilDate < requestedEnd ? parseDateKey(item.untilDate) : requestedEnd;
    const dates = recurrenceDates(parseTaskRecurrence(item.rule), from, to, 366);
    const candidates = dates
      .filter((slot) => !slots.has(`${item.id}:${slot}`))
      .map((slot) => ({ slot, ...meetingOccurrenceInterval(slot, item) }))
      .filter((occurrence) =>
        item.allDay
          ? occurrence.slot < requestedEnd && addCalendarDaysToDateKey(occurrence.slot, item.endDayOffset) > date
          : occurrence.startAt.getTime() < Date.parse(range.timeMax) &&
            occurrence.endAt.getTime() > Date.parse(range.timeMin),
      );

    for (const occurrence of candidates) {
      if (rows.length >= 5000) throw new Error("Too many meeting occurrences");
      rows.push({
        seriesId: item.id,
        revision: record.revision,
        slot: occurrence.slot,
        start: item.allDay ? occurrence.slot : occurrence.startAt.toISOString(),
        end: item.allDay
          ? addCalendarDaysToDateKey(occurrence.slot, item.endDayOffset)
          : occurrence.endAt.toISOString(),
      });
    }
  }
  return rows;
}
