import { parseCalendarDocument, expandCalendarItem, type CalendarItem } from "./parser";

import { normalizeICalendar } from "../caldav/ical";
import { parseDateKey } from "@/lib/date";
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
  return JSON.stringify([doc.items[0].uid, rows]);
}
