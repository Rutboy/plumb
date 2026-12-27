import ICAL from "ical.js";
import { calendarTimeOffset } from "../timezone";
import { parseDateKey } from "@/lib/date";
import { z } from "zod";
const dateTime = z.iso.datetime({ local: true });

/** Request-local IANA fallback when a server omits VTIMEZONE. Intl supplies
 * the maintained timezone database; ICAL still handles the RFC5545 recurrence.
 * Ambiguous times choose the first instant; gap times use the preceding offset.
 */
export function ianaTimezone(name: string): ICAL.Timezone {
  const zone = new ICAL.Timezone({ tzid: name });
  zone.utcOffset = calendarTimeOffset(name);
  return zone;
}

export function bindCalendarTimezones(root: ICAL.Component, floatingZone?: string) {
  const zones = new Map<string, ICAL.Timezone>();
  const zone = (name: string) => {
    if (!zones.has(name)) zones.set(name, root.getTimeZoneByID(name) ?? ianaTimezone(name));
    return zones.get(name)!;
  };
  for (const component of root.getAllSubcomponents("vevent")) {
    for (const name of ["dtstart", "dtend", "recurrence-id", "rdate", "exdate"]) {
      for (const property of component.getAllProperties(name)) {
        // Check original jCal values before ICAL.Time can roll an invalid date.
        if (property.type === "date" || property.type === "date-time") {
          for (const raw of property.toJSON().slice(3)) {
            if (typeof raw !== "string") throw new Error("Invalid event time");
            parseDateKey(raw.slice(0, 10));
            if (property.type === "date-time") dateTime.parse(raw);
          }
        }
        if (property.type === "period") {
          for (const pair of property.toJSON().slice(3)) {
            if (!Array.isArray(pair) || pair.length !== 2) throw Error("Invalid period");
            for (const [index, raw] of pair.entries()) {
              if (typeof raw !== "string") throw Error("Invalid period");
              if (index === 1 && raw.startsWith("P")) continue;
              parseDateKey(raw.slice(0, 10));
              dateTime.parse(raw);
            }
          }
        }
        for (const value of property.getValues()) {
          const times = value instanceof ICAL.Period ? [value.start, value.end].filter(Boolean) : [value];
          for (const time of times) {
            if (!(time instanceof ICAL.Time) || time.isDate || time.zone === ICAL.Timezone.utcTimezone) continue;
            const tzid = property.getParameter("tzid");
            if (typeof tzid === "string") time.zone = zone(tzid);
            else if (floatingZone) time.zone = zone(floatingZone);
          }
        }
      }
    }
  }
}
