import { parseCalendarDocument, expandCalendarItem, type CalendarItem } from "./parser";

import { normalizeICalendar } from "../caldav/ical";
import { parseDateKey } from "@/lib/date";
// Only this compiled module runs in the native JS context. File strings are
// arguments to these functions and never evaluated as program text.
export function prepare(body: string, zone: string) {
  const doc = parseCalendarDocument(body, zone);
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
