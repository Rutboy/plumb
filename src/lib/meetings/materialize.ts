import { addCalendarDaysToDateKey, dateKeyToLocalDate, nextDateKey, parseDateKey, type DateKey } from "@/lib/date";
import { calendarWindowRange } from "@/lib/calendar/day-range";
import { recurrenceDates, parseTaskRecurrence } from "@/lib/tasks/recurrence";
import { meetingOccurrenceInterval, meetingWallTime } from "./time";
import type { Snapshot, Occurrence, EventRecord } from "@/model";

export function eventsInPeriod<T extends EventRecord>(events: T[], period: { from: string; to: string }, zone: string) {
  const { from, to } = period;
  const { timeMin, timeMax } = calendarWindowRange(parseDateKey(from), parseDateKey(to), zone);
  return overlapping(events, from, to, Date.parse(timeMin), Date.parse(timeMax));
}

export function eventsOnDay(events: EventRecord[], day: DateKey): EventRecord[] {
  const next = nextDateKey(day);
  return overlapping(events, day, next, dateKeyToLocalDate(day).getTime(), dateKeyToLocalDate(next).getTime()).sort(
    (a, b) =>
      Number(b.allDay) - Number(a.allDay) ||
      (a.allDay ? a.start.localeCompare(b.start) : Date.parse(a.start) - Date.parse(b.start)) ||
      a.id.localeCompare(b.id),
  );
}

function overlapping<T extends EventRecord>(events: T[], from: string, to: string, start: number, end: number) {
  return events.filter((event) => {
    if (event.allDay) return event.start < to && event.end > from;
    const begins = Date.parse(event.start),
      finishes = Date.parse(event.end);
    return begins < end && (finishes > start || (begins === finishes && begins >= start));
  });
}

export function expandMeetings(data: Pick<Snapshot, "series" | "slots">, date: DateKey, end: DateKey, zone: string) {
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
