import ICAL from "ical.js";
import { bindCalendarTimezones } from "./timezone";

/** RFC5545 includes DTSTART in the recurrence set, even without RRULE.
 * ical.js 2.2.1's RDATE-only iterator omits it. Supply the missing inclusion on
 * a private tree so reads and write membership checks share the library's
 * EXDATE handling without adding synthetic properties to a PUT resource. */
export function calendarRecurrenceIterator(event: ICAL.Event, zone?: string) {
  if (
    event.component.hasProperty("rrule") ||
    !event.component.hasProperty("rdate") ||
    event.component
      .getAllProperties("rdate")
      .some((p) => p.getValues().some((v) => v instanceof ICAL.Time && v.compare(event.startDate) === 0))
  )
    return event.iterator();
  const clone = (component: ICAL.Component) => new ICAL.Component(JSON.parse(JSON.stringify(component.toJSON())));
  const root = new ICAL.Component("vcalendar"),
    component = clone(event.component);
  for (const definition of event.component.parent?.getAllSubcomponents("vtimezone") ?? [])
    root.addSubcomponent(clone(definition));
  root.addSubcomponent(component);
  bindCalendarTimezones(root, zone);
  const copy = new ICAL.Event(component),
    inclusion = new ICAL.Property("rdate");
  inclusion.setValue(copy.startDate.clone());
  const tzid = component.getFirstProperty("dtstart")?.getParameter("tzid");
  if (typeof tzid === "string" && !copy.startDate.isDate) inclusion.setParameter("tzid", tzid);
  component.addProperty(inclusion);
  return copy.iterator();
}
