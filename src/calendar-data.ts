import ICAL from "ical.js";
import { bindCalendarTimezones } from "./lib/calendar/caldav/timezone";
import { calendarRecurrenceIterator } from "./lib/calendar/caldav/recurrence";
import { dateKeyToLocalDate, nextDateKey, parseDateKey, type DateKey } from "./lib/date";
import type { EventRecord } from "./model";

export function newAllDayEvent(id: string, calendarId: string, day: DateKey): EventRecord {
  return {
    id,
    calendarId,
    title: "",
    start: day,
    end: nextDateKey(day),
    allDay: true,
    location: "",
    description: "",
    noteId: null,
    importKey: null,
  };
}

function recurrenceKey(time: ICAL.Time) {
  return time.isDate ? time.toString() : String(time.toUnixTime());
}

export function parseCalendar(source: string, calendarId: string, untitled: string, now = new Date()): EventRecord[] {
  const root = new ICAL.Component(ICAL.parse(source.replace(/^\uFEFF/, "")));
  if (root.name !== "vcalendar") throw new Error("Invalid iCalendar document");
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  bindCalendarTimezones(root, timezone);
  const groups = new Map<string, Map<string, ICAL.Event>>();
  const periods = new Map<ICAL.Component, Map<string, ICAL.Period>>();
  const canceled = (event: ICAL.Event) => event.component.getFirstPropertyValue("status") === "CANCELLED";
  for (const component of root.getAllSubcomponents("vevent")) {
    if (!component.hasProperty("dtstart") && component.hasProperty("recurrence-id")) {
      component.addPropertyWithValue("dtstart", component.getFirstPropertyValue("recurrence-id"));
    }
    for (const property of component.getAllProperties("rdate")) {
      if (property.type !== "period") continue;
      const values = property.getValues() as ICAL.Period[];
      const index = periods.get(component) ?? new Map<string, ICAL.Period>();
      for (const period of values) index.set(recurrenceKey(period.start), period);
      periods.set(component, index);
      property.resetType("date-time");
      property.setValues(values.map((period) => period.start));
    }
    const event = new ICAL.Event(component, { exceptions: [], strictExceptions: true });
    if (!event.uid) throw new Error("Missing VEVENT UID");
    const key = event.isRecurrenceException() ? recurrenceKey(event.recurrenceId) : "master";
    const group = groups.get(event.uid) ?? new Map<string, ICAL.Event>();
    const previous = group.get(key);
    if (!previous || Number(event.sequence) >= Number(previous.sequence)) group.set(key, event);
    groups.set(event.uid, group);
  }
  const endWindow = new Date(now);
  endWindow.setFullYear(now.getFullYear() + 2);
  const last = endWindow.getTime();
  const result = new Map<string, EventRecord>();
  const endDay = endWindow.toISOString().slice(0, 10);
  let iterations = 0;
  function emit(event: ICAL.Event, start: ICAL.Time, end: ICAL.Time, occurrence?: ICAL.Time, master?: ICAL.Event) {
    if (canceled(event)) return;
    const encode = (time: ICAL.Time) =>
      time.isDate ? parseDateKey(time.toString()) : new Date(time.toUnixTime() * 1000).toISOString();
    const importKey = JSON.stringify([event.uid, occurrence ? recurrenceKey(occurrence) : null]);
    result.set(importKey, {
      id: crypto.randomUUID(),
      calendarId,
      importKey,
      noteId: null,
      allDay: start.isDate,
      start: encode(start),
      end: encode(end),
      title: event.summary?.trim() || master?.summary?.trim() || untitled,
      location: event.location ?? master?.location ?? "",
      description: event.description ?? master?.description ?? "",
    });
    if (result.size > 50_000) throw new Error("iCalendar expansion exceeds the import limit");
  }
  for (const group of groups.values()) {
    const master = group.get("master");
    if (master && canceled(master)) continue;
    const exceptions = [...group.entries()].filter(([key]) => key !== "master").map(([, event]) => event);
    if (master?.isRecurring()) {
      for (const exception of exceptions) master.relateException(exception);
      const iterator = calendarRecurrenceIterator(master, timezone);
      for (let occurrence = iterator.next(); occurrence; occurrence = iterator.next()) {
        if (++iterations > 150_000) throw new Error("iCalendar expansion exceeds the import limit");
        if (occurrence.isDate ? occurrence.toString() > endDay : occurrence.toUnixTime() * 1000 > last) break;
        const detail: ReturnType<ICAL.Event["getOccurrenceDetails"]> = master.getOccurrenceDetails(occurrence);
        const period =
          detail.item === master ? periods.get(master.component)?.get(recurrenceKey(occurrence)) : undefined;
        if (detail.item === master || detail.item.modifiesFuture()) {
          emit(detail.item, period?.start ?? detail.startDate, period?.getEnd() ?? detail.endDate, occurrence, master);
        }
      }
    } else if (master) emit(master, master.startDate, master.endDate);
    for (const item of exceptions) emit(item, item.startDate, item.endDate, item.recurrenceId, master);
  }
  return [...result.values()];
}

export function eventsOnDay(events: EventRecord[], day: DateKey): EventRecord[] {
  const next = nextDateKey(day);
  const start = dateKeyToLocalDate(day).getTime();
  const end = dateKeyToLocalDate(next).getTime();
  return events.filter((event) => {
    if (event.allDay) return event.start < next && event.end > day;
    const from = Date.parse(event.start);
    const to = Date.parse(event.end);
    return from < end && (to > start || (to === from && from >= start));
  });
}
