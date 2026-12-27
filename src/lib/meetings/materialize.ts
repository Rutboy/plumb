import { floatingInstant } from "@/lib/calendar/time-basis";
import { addCalendarDaysToDateKey, dateKeyToLocalDate, nextDateKey, parseDateKey, type DateKey } from "@/lib/date";
import { calendarWindowRange } from "@/lib/calendar/day-range";
import { recurrenceDates, parseTaskRecurrence } from "@/lib/tasks/recurrence";
import { meetingOccurrenceInterval, meetingWallTime } from "./time";
import type { Snapshot, Occurrence, EventRecord } from "@/model";

export function projectFloating<T extends EventRecord>(event: T, zone: string): T {
  const source = event.sourceTime;
  if (!source || (source.basis !== "FLOATING" && source.endBasis !== "FLOATING")) return event;
  return {
    ...event,
    ...(source.basis === "FLOATING"
      ? { start: floatingInstant(source.start, zone).toISOString(), timeZone: zone }
      : {}),
    ...(source.endBasis === "FLOATING" ? { end: floatingInstant(source.end, zone).toISOString() } : {}),
  };
}

export function eventsInPeriod<T extends EventRecord>(events: T[], period: { from: string; to: string }, zone: string) {
  const { from, to } = period;
  const { timeMin, timeMax } = calendarWindowRange(parseDateKey(from), parseDateKey(to), zone);
  return overlapping(events, from, to, Date.parse(timeMin), Date.parse(timeMax));
}

export function eventsOnDay(events: EventRecord[], day: DateKey): EventRecord[] {
  const next = nextDateKey(day);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return overlapping(
    events.map((e) => projectFloating(e, zone)),
    day,
    next,
    dateKeyToLocalDate(day).getTime(),
    dateKeyToLocalDate(next).getTime(),
  ).sort(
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

export function expandMeetings(
  data: Pick<Snapshot, "series" | "slots">,
  date: DateKey,
  end: DateKey,
  zone: string,
  mode: "complete" | "batch" = "complete",
) {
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
    for (const slot of dates) {
      if (slots.has(`${item.id}:${slot}`)) continue;
      let start: string, finish: string;
      if (item.allDay) {
        start = slot;
        finish = addCalendarDaysToDateKey(slot, item.endDayOffset);
        if (slot >= requestedEnd || finish <= date) continue;
      } else {
        const { startAt, endAt } = meetingOccurrenceInterval(slot, item);
        if (startAt.getTime() >= Date.parse(range.timeMax) || endAt.getTime() <= Date.parse(range.timeMin)) continue;
        start = startAt.toISOString();
        finish = endAt.toISOString();
      }
      if (rows.length >= 5000) {
        // The UI resumes on the next committed snapshot. A single-pass
        // projection must never report a partial range as complete.
        if (mode === "batch") return rows;
        throw new Error("Too many meeting occurrences");
      }
      rows.push({ seriesId: item.id, revision: record.revision, slot, start, end: finish });
    }
  }
  return rows;
}
