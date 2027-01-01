export { prepareWrite } from "../caldav/write-ical";
import { writeFlags, calDAVObject } from "../caldav/write-ical";
import { verifyYandexCreate } from "../caldav/yandex-create";
import ICAL from "ical.js";
import { timeZoneSchema } from "../validation";
import { parseCalendarDocument, expandCalendarItem, type CalendarItem } from "./parser";

import { normalizeICalendar } from "../caldav/ical";
import { parseDateKey, addCalendarDaysToDateKey } from "@/lib/date";
// Only this compiled module runs in the native JS context. File strings are
// arguments to these functions and never evaluated as program text.
export function prepare(body: string, zone: string, strict = false) {
  const doc = parseCalendarDocument(body, zone, strict);
  // One normalization pass for singletons. No date window or recurrence
  // expansion is needed for events with a null original identity.
  const singles = doc.items.filter((item) => !item.recurring && !item.cancelled);
  const date = parseDateKey("2000-01-01");
  for (let i = 0; i < singles.length; i += 128) {
    const batch = singles.slice(i, i + 128);
    const rows = normalizeICalendar(
      batch.map((item) =>
        item.ical.replace(/END:VCALENDAR\s*$/, () => [...doc.timezones, "END:VCALENDAR"].join("\r\n")),
      ),
      { id: "ics", name: "iCalendar", primary: false },
      date,
      zone,
      "",
      date,
      { existingIdentities: batch.map((item) => JSON.stringify([item.uid, null])), includeCivilDates: true },
    );
    const byId = new Map(rows.map((row) => [row.providerEventId, row]));
    for (const item of batch) {
      item.event = byId.get(item.uid);
      if (!item.event) throw Error("Missing event");
    }
  }
  return JSON.stringify(doc);
}
export function replacement(raw: string, zones: string) {
  const item: CalendarItem = JSON.parse(raw);
  const replacement = { cancelled: [] as string[] };
  const day = parseDateKey(item.anchor);
  const body = item.ical.replace(/END:VCALENDAR\s*$/, () => [...JSON.parse(zones), "END:VCALENDAR"].join("\r\n"));
  const events = normalizeICalendar(
    [body],
    { id: "ics", name: "iCalendar", primary: false },
    day,
    item.timeZone,
    "",
    addCalendarDaysToDateKey(day, 1),
    { replacement, includeOriginalDate: true, includeCivilDates: true },
  );
  return JSON.stringify([events, replacement.cancelled]);
}

export function expand(raw: string, zones: string, from: string, to: string, zone: string) {
  const item: CalendarItem = JSON.parse(raw);
  return JSON.stringify(expandCalendarItem(item, JSON.parse(zones), from, to, zone));
}

// Recheck materialized slots by their original keys, including distant moves.
// Also exercise the iterator for new rules before replacing a good snapshot.
export function reconcile(raw: string, stored: string) {
  const doc = JSON.parse(raw);
  type Slots = [string, string][];
  const known = new Map<string, { slots: Slots; hash: string | null; zone: string }>();
  for (const [uid, slots, hash, zone] of JSON.parse(stored)) known.set(uid, { slots, hash, zone });
  const result = [];
  for (const item of doc.items as CalendarItem[]) {
    if (!item.recurring || item.cancelled) continue;
    const old = known.get(item.uid);
    if (old?.hash === item.hash && old.zone === item.timeZone) continue;
    const slots = old?.slots ?? [];
    const last = slots.reduce((max, [, date]) => (date > max ? date : max), item.anchor);
    const end = new Date(last + "T00:00:00Z");
    end.setUTCDate(end.getUTCDate() + 2);
    const rows = [];
    for (let i = 0; i < Math.max(1, slots.length); i += 5000) {
      rows.push(
        ...expandCalendarItem(
          item,
          doc.timezones,
          item.anchor,
          end.toISOString().slice(0, 10),
          item.timeZone,
          slots.slice(i, i + 5000).map(([id]) => id),
        ),
      );
    }
    result.push([item.uid, rows]);
  }
  return JSON.stringify(result);
}

// A DAV resource owns exactly one UID. Validate even cancelled and padded
// components before an empty projection can be considered authoritative.
export function davResourceUid(body: string) {
  const doc = parseCalendarDocument(body, "UTC", true);
  if (doc.items.length !== 1 || doc.invalidCount || doc.warnings.includes("UNSUPPORTED_COMPONENTS")) throw Error();
  const uid = doc.items[0].uid;
  // The import parser can group duplicates. Reject repeated UID properties
  // and differing UID values on any VEVENT in the original resource.
  calDAVObject(body, uid);
  return uid;
}

export function report(body: string, from: string, to: string, login: string) {
  const doc = parseCalendarDocument(body, "UTC", true);
  if (doc.items.length !== 1 || doc.invalidCount) throw Error();
  const rows = normalizeICalendar(
    [body],
    { id: "dav", name: "CalDAV", primary: false },
    parseDateKey(from),
    "UTC",
    login.includes("@") ? login : "",
    parseDateKey(to),
    { includeOriginalDate: true, includeCivilDates: true, uniqueSlots: true },
  );
  const uid = doc.items[0].uid;
  let flags: ReturnType<typeof writeFlags> | undefined;
  try {
    flags = writeFlags(body, uid);
  } catch {
    /* Larger/unsupported resources stay readable. */
  }
  return JSON.stringify([uid, rows, flags]);
}

// Project the affected window plus all previously known original identities.
export function projectWrite(raw: string) {
  const { body, uid, proof, login, date, slots, yandexCreate } = JSON.parse(raw);
  const { root } = calDAVObject(body, uid);
  let projectionBody = body;
  if (typeof yandexCreate === "string") {
    verifyYandexCreate(yandexCreate, body, uid, proof, login);
    // The verified user fields match. Leave provider-added metadata out of the initial projection.
    projectionBody = yandexCreate;
  } else if (
    proof &&
    (root.getAllProperties("x-plumb-operation").length !== 1 ||
      root.getFirstPropertyValue("x-plumb-operation") !== proof)
  )
    throw Error();
  const first = parseDateKey(date);
  const [owner, rows, flags] = JSON.parse(
    report(projectionBody, addCalendarDaysToDateKey(first, -2), addCalendarDaysToDateKey(first, 58), login),
  );
  if (owner !== uid || !flags) throw Error();
  const known = new Map<string, unknown>();
  for (const row of rows) known.set(row.sourceInstanceId, row);
  if (slots.length) {
    const last = slots.reduce((max: string, identity: string) => {
      const key = JSON.parse(identity)[1];
      if (!key) return max;
      const day = key.startsWith("instant:")
        ? new Date(Number(key.slice(8)) * 1000).toISOString().slice(0, 10)
        : key.split(":")[1].slice(0, 10);
      return max > day ? max : day;
    }, first);
    for (const row of normalizeICalendar(
      [projectionBody],
      { id: "dav", name: "CalDAV", primary: false },
      first,
      "UTC",
      login.includes("@") ? login : "",
      addCalendarDaysToDateKey(parseDateKey(last), 3),
      { existingIdentities: slots, includeOriginalDate: true, includeCivilDates: true, uniqueSlots: true },
    ))
      known.set(row.sourceInstanceId!, row);
  }
  if (known.size > 10000) throw Error();
  return JSON.stringify({ rows: [...known.values()], flags });
}

// Only structural timezone data crosses into the catalog. Ignore unrelated
// properties (URLs, descriptions, extension data) and never register a zone
// globally or change the event's own time basis.
export function calendarTimezone(raw: string) {
  const text = raw.trim();
  if (timeZoneSchema.safeParse(text).success) return JSON.stringify({ tzid: text });
  const body = /^BEGIN:VTIMEZONE\r?\n/i.test(text)
    ? "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n" + text + "\r\nEND:VCALENDAR"
    : text;
  for (const line of body.replace(/\r?\n[ \t]/g, "").split(/\r?\n/)) {
    if (!/^(?:DTSTART|RDATE):/i.test(line)) continue;
    for (const stamp of line.slice(line.indexOf(":") + 1).split(",")) {
      if (!/^\d{8}T(?:[01]\d|2[0-3])[0-5]\d[0-5]\d$/.test(stamp)) throw Error();
      parseDateKey(stamp.slice(0, 4) + "-" + stamp.slice(4, 6) + "-" + stamp.slice(6, 8));
    }
  }
  const doc = parseCalendarDocument(body, "UTC", true);
  if (doc.timezones.length !== 1 || doc.items.length || doc.warnings.length) throw Error();
  const zone = new ICAL.Component(ICAL.parse(doc.timezones[0]));
  const tzid = zone.getFirstPropertyValue("tzid");
  if (
    typeof tzid !== "string" ||
    zone.getAllProperties("tzid").length !== 1 ||
    !/^[A-Za-z0-9_+./-]{1,100}$/.test(tzid) ||
    tzid.includes("..")
  )
    throw Error();
  const parts = zone.getAllSubcomponents();
  if (!parts.length || parts.length > 128) throw Error();
  const lines = ["BEGIN:VTIMEZONE", "TZID:" + tzid];
  for (const part of parts) {
    const type = part.name.toUpperCase();
    if (type !== "STANDARD" && type !== "DAYLIGHT") throw Error();
    lines.push("BEGIN:" + type);
    for (const key of ["dtstart", "tzoffsetfrom", "tzoffsetto"]) {
      if (part.getAllProperties(key).length !== 1) throw Error();
    }
    for (const property of part.getAllProperties()) {
      if (!["dtstart", "tzoffsetfrom", "tzoffsetto", "rrule", "rdate"].includes(property.name)) continue;
      property.getFirstValue();
      const line = property.toICALString().replace(/\r?\n[ \t]/g, "");
      if (!/^[A-Z]+:[A-Za-z0-9;=.,+\-]+$/.test(line)) throw Error();
      if (property.name.startsWith("tzoffset") && !/^[A-Z]+:[+-](?:[01]\d|2[0-3])[0-5]\d(?:[0-5]\d)?$/.test(line))
        throw Error();
      if (property.name === "dtstart" && !/^DTSTART:\d{8}T(?:[01]\d|2[0-3])[0-5]\d[0-5]\d$/.test(line)) throw Error();
      lines.push(line);
    }
    lines.push("END:" + type);
  }
  return JSON.stringify({ tzid, definition: [...lines, "END:VTIMEZONE"].join("\r\n") });
}
