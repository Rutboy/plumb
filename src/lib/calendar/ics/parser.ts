import ICAL from "ical.js";
import { addCalendarDaysToDateKey, parseDateKey } from "@/lib/date";
import { timeZoneSchema } from "@/lib/calendar/validation";
import { normalizeICalendar } from "@/lib/calendar/caldav/ical";
import { bindCalendarTimezones } from "@/lib/calendar/caldav/timezone";
import type { CalendarEventDTO } from "@/lib/calendar/types";

const ICS_MAX_BYTES = 32 * 1024 * 1024;
const ICS_MAX_EVENTS = 5000;
class CalendarImportError extends Error {}
declare const nativeDigest: ((s: string) => string) | undefined;
export type CalendarItem = {
  uid: string;
  hash: string;
  ical: string;
  recurring: boolean;
  cancelled: boolean;
  anchor: string;
  timeZone: string;
  event?: CalendarEventDTO;
};
export type CalendarDocument = {
  version: 1;
  name: string;
  eventCount: number;
  seriesCount: number;
  invalidCount: number;
  range: { from: string | null; to: string | null; unbounded: boolean };
  warnings: string[];
  timezones: string[];
  items: CalendarItem[];
};
export const icsDigest = (value: unknown) =>
  typeof nativeDigest === "undefined" ? JSON.stringify(value) : nativeDigest(JSON.stringify(value));
export const invalidIcs = () => new Error("Invalid iCalendar");
const wrap = (events: string[], timezones: string[] = []) =>
  `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${[...timezones, ...events].join("\r\n")}\r\nEND:VCALENDAR\r\n`;
function latestMaster(events: ICAL.Component[]) {
  return events
    .filter((c) => !c.hasProperty("recurrence-id"))
    .sort(
      (a, b) =>
        Number(b.getFirstPropertyValue("sequence") ?? 0) - Number(a.getFirstPropertyValue("sequence") ?? 0) ||
        String(b.getFirstPropertyValue("dtstamp") ?? "").localeCompare(
          String(a.getFirstPropertyValue("dtstamp") ?? ""),
        ) ||
        b.toString().localeCompare(a.toString()),
    )[0];
}

function* contentLines(body: string) {
  let start = body.charCodeAt(0) === 0xfeff ? 1 : 0;
  let previous = "";
  while (start < body.length) {
    const lf = body.indexOf("\n", start);
    const end = lf < 0 ? body.length : lf;
    const line = body.slice(start, body[end - 1] === "\r" ? end - 1 : end);
    if (line.startsWith(" ") || line.startsWith("\t")) previous += line.slice(1);
    else {
      if (previous) yield previous;
      previous = line;
    }
    start = end + 1;
  }
  if (previous) yield previous;
}

/** A UID group retains the full RFC5545 source, including overrides. This is
 * never translated into the narrower native task recurrence language. No URLs
 * or attachments in the document are dereferenced. Called in an isolated child. */
export function parseCalendarDocument(body: string, timeZone: string, strict = false): CalendarDocument {
  try {
    timeZoneSchema.parse(timeZone);
    // The native host checks byte length before entering the JS runtime.
    if (typeof TextEncoder !== "undefined" && new TextEncoder().encode(body).length > ICS_MAX_BYTES)
      throw new CalendarImportError("CALENDAR_LIMIT");
    if (!body || body.includes("\u0000")) throw invalidIcs();
    // Scan physical lines once. Full-document regexp replace/split can spend
    // the interpreter budget on a single large, unrelated extension property.
    const stack: string[] = [];
    let roots = 0;
    for (const line of contentLines(body)) {
      if (strict) {
        // ical.js tolerates mismatched END tags. Never infer deletions from
        // an unbalanced tree or a response containing several calendars.
        if (!line.trim()) continue;
        const tag = /^(BEGIN|END):([A-Z0-9-]+)$/i.exec(line);
        if (!tag) {
          if (
            stack.length === 1 &&
            /^(DTSTART|DTEND|RECURRENCE-ID|RRULE|RDATE|EXDATE|SUMMARY|DURATION|STATUS|LOCATION)(?:;|:)/i.test(line)
          )
            throw invalidIcs();
          if (!stack.length || !line.includes(":") || /^\s*(BEGIN|END)\b/i.test(line)) throw invalidIcs();
        } else {
          const kind = tag[2].toLowerCase();
          if (tag[1].toUpperCase() === "BEGIN") {
            const parent = stack.at(-1);
            const valid =
              parent === undefined
                ? kind === "vcalendar" && ++roots === 1
                : parent === "vcalendar"
                  ? ["vevent", "vtimezone", "vtodo", "vjournal", "vfreebusy"].includes(kind)
                  : parent === "vtimezone"
                    ? kind === "standard" || kind === "daylight"
                    : (parent === "vevent" || parent === "vtodo") && kind === "valarm";
            if (!valid) throw invalidIcs();
            stack.push(kind);
          } else if (stack.pop() !== kind) throw invalidIcs();
        }
      }
      // Reject malformed counts before ical.js coerces INTERVAL=0 to 1.
      if (!/^RRULE(?:;[^:]*)?:/i.test(line)) continue;
      for (const match of line.slice(line.indexOf(":") + 1).matchAll(/(?:^|;)(?:INTERVAL|COUNT)=([^;]*)/gi)) {
        if (!/^\d+$/.test(match[1]) || !Number.isSafeInteger(Number(match[1])) || Number(match[1]) < 1)
          throw invalidIcs();
      }
    }
    if (strict && (stack.length || roots !== 1)) throw invalidIcs();
    const root = new ICAL.Component(ICAL.parse(body.replace(/^\uFEFF/, "")));
    if (
      root.name !== "vcalendar" ||
      body.trimEnd().slice(-"END:VCALENDAR".length).toUpperCase() !== "END:VCALENDAR" ||
      root.getFirstPropertyValue("version") !== "2.0"
    )
      throw invalidIcs();
    if (strict) {
      const methods = root.getAllProperties("method");
      if (methods.length > 1 || methods.some((m) => String(m.getFirstValue()).toUpperCase() !== "PUBLISH"))
        throw invalidIcs();
    }
    const components = root.getAllSubcomponents("vevent");
    if (strict && !components.length && root.getAllSubcomponents().some((c) => c.name !== "vtimezone"))
      throw invalidIcs();
    if (components.length > ICS_MAX_EVENTS) throw new CalendarImportError("CALENDAR_LIMIT");
    const timezones = root.getAllSubcomponents("vtimezone").map((c) => c.toString());
    if (timezones.join("").length > 65_536) throw new CalendarImportError("CALENDAR_LIMIT");
    const warnings = new Set<string>();
    if (root.getAllSubcomponents().some((c) => !["vevent", "vtimezone"].includes(c.name)))
      warnings.add("UNSUPPORTED_COMPONENTS");
    const groups = new Map<string, Map<string, ICAL.Component>>();
    let invalidCount = 0;
    for (const component of components) {
      try {
        const uid = String(component.getFirstPropertyValue("uid") ?? "");
        if (!uid || uid.length > 1024) throw invalidIcs();
        if (component.toString().length > 100_000 || component.getAllProperties().length > 512)
          throw new CalendarImportError("CALENDAR_LIMIT");
        if (component.hasProperty("attach")) warnings.add("UNSUPPORTED_ATTACHMENTS");
        if (component.getAllSubcomponents().length) warnings.add("UNSUPPORTED_ALARMS");
        for (const property of component.getAllProperties("rrule")) {
          const raw = property.toJSON()[3] as Record<string, unknown>;
          if (
            (raw.interval !== undefined && (!Number.isInteger(raw.interval) || Number(raw.interval) < 1)) ||
            (raw.count !== undefined && (!Number.isInteger(raw.count) || Number(raw.count) < 1))
          )
            throw invalidIcs();
          const rule = property.getFirstValue() as ICAL.Recur;
          if (!["SECONDLY", "MINUTELY", "HOURLY", "DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(rule.freq))
            throw invalidIcs();
          if (typeof raw.until === "string") parseDateKey(raw.until.slice(0, 10));
        }
        for (const name of ["summary", "description", "location"]) {
          const value = String(component.getFirstPropertyValue(name) ?? "");
          if (value.length > (name === "summary" ? 200 : name === "location" ? 1000 : 16_000)) throw invalidIcs();
        }
        const cancelled = String(component.getFirstPropertyValue("status")).toUpperCase() === "CANCELLED";
        const start = component.getFirstPropertyValue("dtstart") as ICAL.Time | null;
        const recurrence = component.getFirstPropertyValue("recurrence-id") as ICAL.Time | null;
        if (!(start instanceof ICAL.Time) && !(cancelled && (!recurrence || recurrence instanceof ICAL.Time)))
          throw invalidIcs();
        // Bind a private component tree: never register mutable global timezones.
        const check = new ICAL.Component(ICAL.parse(wrap([component.toString()], timezones)));
        bindCalendarTimezones(check, timeZone);
        for (const property of check.getFirstSubcomponent("vevent")!.getAllProperties("rdate")) {
          for (const value of property.getValues())
            if (value instanceof ICAL.Period && value.getEnd().compare(value.start) <= 0) throw invalidIcs();
        }
        const evt = new ICAL.Event(check.getFirstSubcomponent("vevent")!);
        if (
          start &&
          (evt.startDate.isDate !== evt.endDate.isDate ||
            (evt.startDate.isDate && evt.endDate.compare(evt.startDate) === 0) ||
            !Number.isFinite(evt.startDate.toUnixTime()) ||
            evt.endDate.compare(evt.startDate) < 0)
        )
          throw invalidIcs();
        const group = groups.get(uid) ?? new Map<string, ICAL.Component>();
        group.set(component.toString(), component);
        groups.set(uid, group);
      } catch (error) {
        if (strict && error instanceof CalendarImportError) throw error;
        if (strict) throw invalidIcs();
        invalidCount++;
        warnings.add("INVALID_EVENT");
      }
    }
    const items: CalendarItem[] = [];
    const dates: string[] = [];
    let unbounded = false;
    for (const [uid, unique] of groups) {
      const events = [...unique.values()];
      const master = latestMaster(events);
      const recurring = events.some(
        (c) => c.hasProperty("rrule") || c.hasProperty("rdate") || c.hasProperty("recurrence-id"),
      );
      const startProperty =
        master?.getFirstProperty("dtstart") ??
        events[0].getFirstProperty("dtstart") ??
        events[0].getFirstProperty("recurrence-id");
      const anchor = String(
        (startProperty?.getFirstValue() as ICAL.Time | undefined)?.toString() ?? "1970-01-01",
      ).slice(0, 10);
      parseDateKey(anchor);
      const zone = startProperty?.getParameter("tzid");
      const itemZone =
        typeof zone === "string" && timeZoneSchema.safeParse(zone).success
          ? zone
          : String(startProperty?.getFirstValue()).endsWith("Z")
            ? "UTC"
            : timeZone;
      const serialized = [...unique.keys()].sort();
      if (serialized.join("").length > 4_900_000) throw new CalendarImportError("CALENDAR_LIMIT");
      const cancelled = Boolean(master && String(master.getFirstPropertyValue("status")).toUpperCase() === "CANCELLED");
      for (const component of events) {
        for (const name of ["dtstart", "dtend", "recurrence-id", "rdate", "exdate"])
          for (const property of component.getAllProperties(name)) {
            for (const value of property.getValues())
              for (const time of value instanceof ICAL.Period ? [value.start, value.getEnd()] : [value]) {
                if (time instanceof ICAL.Time) dates.push(time.toString().slice(0, 10));
              }
          }
        for (const property of component.getAllProperties("rrule")) {
          const rule = property.getFirstValue() as ICAL.Recur;
          if (!rule.until && !rule.count) unbounded = true;
          if (rule.until) dates.push(rule.until.toString().slice(0, 10));
        }
      }
      items.push({
        uid,
        hash: icsDigest([serialized, timezones]),
        ical: wrap(serialized),
        recurring,
        cancelled,
        anchor,
        timeZone: itemZone,
      });
    }
    // An empty export can create a calendar. A file with only unusable
    // events must still fail instead of publishing an empty result.
    if (!strict && components.length && !items.length) throw invalidIcs();
    dates.sort();
    return {
      version: 1,
      name: String(root.getFirstPropertyValue("x-wr-calname") ?? "")
        .trim()
        .slice(0, 200),
      eventCount: items.length,
      seriesCount: items.filter((i) => i.recurring).length,
      invalidCount,
      range: { from: dates[0] ?? null, to: dates.at(-1) ?? null, unbounded },
      warnings: [...warnings].sort(),
      timezones,
      items,
    };
  } catch (error) {
    throw error instanceof CalendarImportError ? error : invalidIcs();
  }
}

export function expandCalendarItem(
  item: CalendarItem,
  timezones: string[],
  from: string,
  to: string,
  zone: string,
  identities?: readonly string[],
): CalendarEventDTO[] {
  if (item.cancelled) return [];
  const root = new ICAL.Component(ICAL.parse(item.ical));
  const body = wrap(
    root.getAllSubcomponents("vevent").map((c) => c.toString()),
    timezones,
  );
  return normalizeICalendar(
    [body],
    { id: "ics", name: "iCalendar", primary: false },
    parseDateKey(from),
    zone,
    "",
    parseDateKey(to),
    { existingIdentities: identities, includeOriginalDate: true, includeCivilDates: true },
  );
}
export function calendarItemAnchor(item: CalendarItem, timezones: string[], zone: string) {
  if (item.cancelled) return undefined;
  const root = new ICAL.Component(ICAL.parse(item.ical));
  const master = latestMaster(root.getAllSubcomponents("vevent")) ?? root.getFirstSubcomponent("vevent")!;
  for (const name of ["rrule", "rdate", "exdate", "recurrence-id"]) master.removeAllProperties(name);
  const single = { ...item, ical: wrap([master.toString()]), recurring: false };
  return expandCalendarItem(
    single,
    timezones,
    item.anchor,
    addCalendarDaysToDateKey(parseDateKey(item.anchor), 2),
    zone,
    [JSON.stringify([item.uid, null])],
  )[0];
}
