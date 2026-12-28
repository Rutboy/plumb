import ICAL from "ical.js";
import { addCalendarDaysToDateKey, parseDateKey, type DateKey } from "@/lib/date";
import { calendarDayRange, calendarWindowRange } from "../day-range";
class CalendarInvalidResponseError extends Error {}
class CalendarUnavailableError extends Error {}
import type { CalendarDTO, CalendarEventDTO } from "../types";
import { bindCalendarTimezones, ianaTimezone } from "./timezone";
import { normalizeEventDetails } from "../event-details";
import { calendarRecurrenceIterator } from "./recurrence";

// RECURRENCE-ID may represent the same original start in UTC or a TZID.
// Revisions are identified by the instant, while DATE keeps its civil identity.
export function recurrenceKey(time: ICAL.Time): string {
  if (!time.isDate && time.zone === ICAL.Timezone.localTimezone) return "floating:" + time.toString();
  return time.isDate ? `date:${time.toString()}` : `instant:${time.toUnixTime()}`;
}

export function normalizeICalendar(
  data: string[],
  calendar: CalendarDTO,
  date: DateKey,
  timeZone: string,
  actorEmail: string,
  to: DateKey = addCalendarDaysToDateKey(date, 1),
  options?: {
    existingIdentities?: readonly string[];
    includeOriginalDate?: boolean;
    includeCivilDates?: boolean;
    uniqueSlots?: boolean;
    // Explicit RFC exceptions only when replacing a local imported rule.
    replacement?: { cancelled: string[] };
  },
): CalendarEventDTO[] {
  const existingIdentities = options?.existingIdentities;
  // Public/provider window reads keep their 62-day budget. Reconciliation of
  // already materialized identities can span distant moved dates; it emits
  // only those identities and retains the same iteration/output/time limits.
  const range = existingIdentities
    ? { timeMin: calendarDayRange(date, timeZone).timeMin, timeMax: calendarDayRange(to, timeZone).timeMin }
    : calendarWindowRange(date, to, timeZone);
  const min = Date.parse(range.timeMin),
    max = Date.parse(range.timeMax);
  const identityFilter = existingIdentities ? new Set(existingIdentities) : null;
  if (min === max && !options?.includeCivilDates) return [];
  // Keep the iterator, EXDATE comparisons and exception lookup in civil time.
  // Project only the visible endpoints, after selecting the original identity.
  const display = ianaTimezone(timeZone);
  const millis = (time: ICAL.Time) =>
    (time.toUnixTime() - (time.zone === ICAL.Timezone.localTimezone ? display.utcOffset(time) : 0)) * 1000;
  const events: ICAL.Event[] = [];
  const periods = new Map<ICAL.Component, Map<string, ICAL.Period>>();
  type Basis = NonNullable<CalendarEventDTO["sourceTime"]>["basis"];
  const origins = new Map<
    ICAL.Component,
    { basis: Basis; endBasis: Basis; originalBasis: Basis; tzid?: string; timezones?: string[] }
  >();
  const additions = new Map<ICAL.Component, Map<string, { basis: Basis; tzid?: string }>>();
  try {
    for (const body of data) {
      if (!body || body.length > 5_000_000) throw new Error("Invalid calendar object");
      const root = new ICAL.Component(ICAL.parse(body));
      if (root.name !== "vcalendar") throw new Error("Invalid calendar root");
      const basis = (property: ICAL.Property | null): Basis =>
        property?.type === "date"
          ? "DATE"
          : property?.getParameter("tzid")
            ? "ZONED"
            : String(property?.toJSON()[3] ?? "").endsWith("Z")
              ? "INSTANT"
              : "FLOATING";
      const definitions = root.getAllSubcomponents("vtimezone").map((component) => component.toString());
      const extraDates: { component: ICAL.Component; time: ICAL.Time; basis: Basis; tzid?: string }[] = [];
      if (definitions.join("").length > 65_536) throw new Error("Timezone definition limit");
      for (const component of root.getAllSubcomponents("vevent")) {
        const start = component.getFirstProperty("dtstart") ?? component.getFirstProperty("recurrence-id");
        const original = component.getFirstProperty("recurrence-id") ?? start;
        const tzid = start?.getParameter("tzid");
        origins.set(component, {
          basis: basis(start),
          endBasis: basis(component.getFirstProperty("dtend") ?? start),
          originalBasis: basis(original),
          ...(typeof tzid === "string" ? { tzid } : {}),
        });
        for (const property of component.getAllProperties("rdate"))
          for (const value of property.getValues()) {
            const time = value instanceof ICAL.Period ? value.start : value;
            if (!(time instanceof ICAL.Time)) throw new Error("Invalid recurrence time");
            const extraZone = property.getParameter("tzid");
            extraDates.push({
              component,
              time,
              basis: time.isDate
                ? "DATE"
                : typeof extraZone === "string"
                  ? "ZONED"
                  : time.zone === ICAL.Timezone.utcTimezone
                    ? "INSTANT"
                    : "FLOATING",
              ...(typeof extraZone === "string" ? { tzid: extraZone } : {}),
            });
          }
      }
      bindCalendarTimezones(root);
      for (const extra of extraDates) {
        const map = additions.get(extra.component) ?? new Map();
        map.set(recurrenceKey(extra.time), { basis: extra.basis, ...(extra.tzid ? { tzid: extra.tzid } : {}) });
        additions.set(extra.component, map);
      }
      for (const component of root.getAllSubcomponents("vevent")) {
        // RecurExpansion accepts Time RDATEs, not Period values. Keep RFC5545
        // periods parsed by ICAL, feed their starts to the iterator, and use
        // the period's duration unless an explicit recurrence override wins.
        for (const property of component.getAllProperties("rdate")) {
          if (property.type !== "period") continue;
          const values = property.getValues() as ICAL.Period[];
          const byStart = periods.get(component) ?? new Map<string, ICAL.Period>();
          for (const period of values) {
            if (!(period instanceof ICAL.Period) || period.getEnd().compare(period.start) <= 0)
              throw new Error("Invalid recurrence period");
            byStart.set(period.start.toString(), period);
          }
          periods.set(component, byStart);
          property.resetType("date-time");
          property.setValues(values.map((period) => period.start));
        }
        // Cancelled exceptions may carry only UID, RECURRENCE-ID and STATUS.
        if (
          !component.hasProperty("dtstart") &&
          component.hasProperty("recurrence-id") &&
          String(component.getFirstPropertyValue("status")).toUpperCase() === "CANCELLED"
        ) {
          component.addPropertyWithValue("dtstart", component.getFirstPropertyValue("recurrence-id"));
        }
        const event = new ICAL.Event(component, { exceptions: [], strictExceptions: true });
        const cancelledSeries =
          String(component.getFirstPropertyValue("status")).toUpperCase() === "CANCELLED" &&
          !event.isRecurrenceException();
        if (!event.uid || (!component.hasProperty("dtstart") && !cancelledSeries)) throw new Error("Incomplete event");
        events.push(event);
      }
    }
    const groups = new Map<string, ICAL.Event[]>();
    for (const event of events) groups.set(event.uid, [...(groups.get(event.uid) ?? []), event]);
    const output = new Map<string, CalendarEventDTO>();
    const cancelled = (event: ICAL.Event) =>
      String(event.component.getFirstPropertyValue("status")).toUpperCase() === "CANCELLED";
    const declined = (event: ICAL.Event) =>
      event.component.getAllProperties("attendee").some(
        (property) =>
          String(property.getFirstValue())
            .replace(/^mailto:/i, "")
            .toLowerCase() === actorEmail.toLowerCase() &&
          String(property.getParameter("partstat")).toUpperCase() === "DECLINED",
      );
    const emit = (
      item: ICAL.Event,
      start: ICAL.Time,
      end: ICAL.Time,
      recurrenceId?: ICAL.Time,
      master?: ICAL.Event,
    ) => {
      const attendance = item.component.hasProperty("attendee") ? item : (master ?? item);
      if (cancelled(item) || declined(attendance)) return;
      const allDay = start.isDate;
      if (!allDay && min === max && !identityFilter) return;
      const identity = JSON.stringify([item.uid, recurrenceId ? recurrenceKey(recurrenceId) : null]);
      if (identityFilter && !identityFilter.has(identity)) return;
      const startValue = allDay ? parseDateKey(start.toString()) : new Date(millis(start)).toISOString();
      const endValue = allDay ? parseDateKey(end.toString()) : new Date(millis(end)).toISOString();
      if (
        !options?.replacement &&
        !existingIdentities &&
        (allDay
          ? !(startValue < to && endValue > date)
          : !(
              Date.parse(startValue) < max &&
              (Date.parse(endValue) > min || (endValue === startValue && Date.parse(startValue) >= min))
            ))
      )
        return;
      if (endValue < startValue) throw new Error("Invalid event interval");
      const id = recurrenceId ? `${item.uid}:${recurrenceId.toString()}` : item.uid;
      const privacy = String(
        item.component.getFirstPropertyValue("class") ?? master?.component.getFirstPropertyValue("class") ?? "PUBLIC",
      ).toUpperCase();
      const origin = origins.get(item.component)!;
      const added =
        recurrenceId && (!master || item === master)
          ? additions.get((master ?? item).component)?.get(recurrenceKey(recurrenceId))
          : null;
      const actual = added
        ? {
            basis: added.basis,
            endBasis: added.basis,
            originalBasis: added.basis,
            ...(added.tzid ? { tzid: added.tzid } : {}),
            ...(origin.timezones ? { timezones: origin.timezones } : {}),
          }
        : origin;
      let htmlLink: string | undefined;
      try {
        const url = new URL(String(item.component.getFirstPropertyValue("url") ?? ""));
        if (url.protocol === "https:" && !url.username && !url.password) htmlLink = url.href;
      } catch {
        /* Optional links never become executable URLs. */
      }
      const details = normalizeEventDetails({
        description: String(
          item.component.getFirstPropertyValue("description") ??
            master?.component.getFirstPropertyValue("description") ??
            "",
        ),
        transparency:
          item.component.getFirstPropertyValue("transp") ?? master?.component.getFirstPropertyValue("transp"),
        location: String(
          item.component.getFirstPropertyValue("location") ?? master?.component.getFirstPropertyValue("location") ?? "",
        ),
        callUrl: String(
          item.component.getFirstPropertyValue("conference") ??
            master?.component.getFirstPropertyValue("conference") ??
            "",
        ),
        participants: attendance.component.getAllProperties("attendee").map((property) => ({
          name: property.getParameter("cn"),
          email: String(property.getFirstValue()).replace(/^mailto:/i, ""),
        })),
      });
      output.set(identity, {
        id,
        sourceInstanceId: identity,
        title: (item.summary ?? master?.summary)?.trim() || "Без названия",
        start: startValue,
        end: endValue,
        allDay,
        sensitivity: privacy === "PUBLIC" || privacy === "PRIVATE" || privacy === "CONFIDENTIAL" ? privacy : "UNKNOWN",
        providerEventId: item.uid,
        sourceTime: {
          ...actual,
          start: start.toString().replace(/Z$/, ""),
          end: end.toString().replace(/Z$/, ""),
          ...(options?.includeOriginalDate && recurrenceId
            ? {
                originalDate: (recurrenceId.isDate
                  ? recurrenceId
                  : recurrenceId.convertToZone((master ?? item).startDate.zone)
                )
                  .toString()
                  .slice(0, 10),
              }
            : {}),
          ...(recurrenceId
            ? {
                original: recurrenceId.toString().replace(/Z$/, ""),
                originalBasis: item.isRecurrenceException()
                  ? origin.originalBasis
                  : (added?.basis ?? origins.get((master ?? item).component)!.basis),
              }
            : {}),
        },
        calendarId: calendar.id,
        calendarName: calendar.name,
        ...(htmlLink ? { htmlLink } : {}),
        ...(details ? { details } : {}),
      });
      if (output.size > 10_000) throw new CalendarUnavailableError();
    };
    for (const group of groups.values()) {
      // Choose the latest revision for a UID/RECURRENCE-ID, independent of order.
      const revisions = new Map<string, ICAL.Event>();
      const rank = (event: ICAL.Event) =>
        [
          Number(event.component.getFirstPropertyValue("sequence") ?? 0),
          String(event.component.getFirstPropertyValue("dtstamp") ?? ""),
        ] as const;
      for (const event of group) {
        const key = event.isRecurrenceException() ? recurrenceKey(event.recurrenceId) : "master";
        const previous = revisions.get(key);
        if (previous && options?.uniqueSlots) throw new CalendarInvalidResponseError();
        if (
          !previous ||
          rank(event)[0] > rank(previous)[0] ||
          (rank(event)[0] === rank(previous)[0] && rank(event)[1] >= rank(previous)[1])
        )
          revisions.set(key, event);
      }
      const master = revisions.get("master");
      const exceptions = [...revisions.entries()].filter(([key]) => key !== "master").map(([, event]) => event);
      if (master && cancelled(master)) continue;
      if (options?.replacement) {
        for (const exception of exceptions) {
          const original = exception.recurrenceId;
          if (cancelled(exception)) {
            options.replacement.cancelled.push(
              (original.isDate ? original : original.convertToZone((master ?? exception).startDate.zone))
                .toString()
                .slice(0, 10),
            );
          } else emit(exception, exception.startDate, exception.endDate, original, master);
        }
        continue;
      }
      if (master?.isRecurring()) {
        exceptions.forEach((exception) => master.relateException(exception));
        const iterator = calendarRecurrenceIterator(master);
        // Iteration begins at DTSTART so COUNT and complex BY* rules remain exact.
        // A bounded safety limit fails explicitly instead of truncating a series.
        const lastNeeded =
          max +
          Math.max(
            0,
            ...exceptions
              .filter((event) => event.modifiesFuture())
              .map((event) => (event.recurrenceId.toUnixTime() - event.startDate.toUnixTime()) * 1000),
          );
        let iterations = 0;
        for (let occurrence = iterator.next(); occurrence; occurrence = iterator.next()) {
          if (++iterations > 100_000) throw new CalendarUnavailableError();
          const detail: ReturnType<ICAL.Event["getOccurrenceDetails"]> = master.getOccurrenceDetails(occurrence);
          // Explicit exceptions are emitted separately, including occurrences moved
          // into this day from outside the requested recurrence window or EXDATE.
          const period = detail.item === master ? periods.get(master.component)?.get(occurrence.toString()) : undefined;
          if (detail.item === master || detail.item.modifiesFuture())
            emit(
              detail.item,
              period?.start ?? detail.startDate,
              period?.getEnd() ?? detail.endDate,
              occurrence,
              master,
            );
          if (occurrence.isDate ? occurrence.toString() >= to : millis(occurrence) > lastNeeded + 86400000) break;
        }
      } else if (master) emit(master, master.startDate, master.endDate);
      for (const exception of exceptions)
        emit(exception, exception.startDate, exception.endDate, exception.recurrenceId, master);
    }
    return [...output.values()];
  } catch (error) {
    if (error instanceof CalendarUnavailableError) throw error;
    throw new CalendarInvalidResponseError();
  }
}
