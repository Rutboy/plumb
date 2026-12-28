import { timeZoneSchema } from "../validation";
import ICAL from "ical.js";
import { z } from "zod";
import { addCalendarDaysToDateKey, calendarDayDifference, parseDateKey } from "@/lib/date";
import { MeetingError, meetingInterval, meetingWallTime } from "@/lib/meetings/time";
import { meetingCreateSchema, meetingTimeSchema, type MeetingTime } from "@/lib/meetings/contract";
import { bindCalendarTimezones } from "./timezone";
import { calDAVTimezone } from "./write-timezone";
import { normalizeEventDetails } from "../event-details";
import { calendarRecurrenceIterator } from "./recurrence";
import { normalizeICalendar, recurrenceKey } from "./ical";

type Create = z.infer<typeof meetingCreateSchema>;
const move = meetingTimeSchema.extend({
  action: z.literal("move"),
  title: meetingCreateSchema.shape.title.optional(),
  details: meetingCreateSchema.shape.details,
  changedFields: z
    .array(z.enum(["description", "location", "conference"]))
    .max(3)
    .optional(),
  seriesTimeChanged: z.boolean(),
  acknowledgeGuests: z.boolean(),
});
const change = z.discriminatedUnion("action", [
  move,
  z.strictObject({
    action: z.literal("recurrence"),
    recurrence: meetingCreateSchema.shape.recurrence,
    acknowledgeGuests: z.boolean(),
  }),
  z.strictObject({ action: z.literal("delete"), acknowledgeGuests: z.boolean() }),
]);
type Mutation = z.infer<typeof change>;
declare const nativeBytes: ((s: string) => number) | undefined;
const bytes = (s: string) => (typeof nativeBytes === "function" ? nativeBytes(s) : new TextEncoder().encode(s).length);

const invalid = () =>
  new MeetingError(
    "Этот календарный объект нельзя безопасно изменить. Обновите источник или измените событие в его календаре.",
    422,
  );
export const CALDAV_OBJECT_LIMIT = 100_000;
const clone = (c: ICAL.Component) => new ICAL.Component(JSON.parse(JSON.stringify(c.toJSON())));
export function calDAVObject(body: string, uid: string) {
  try {
    if (bytes(body) > CALDAV_OBJECT_LIMIT || !/END:VCALENDAR\s*$/i.test(body)) throw invalid();
    const root = new ICAL.Component(ICAL.parse(body));
    if (
      bytes(
        root
          .getAllSubcomponents("vtimezone")
          .map((c) => c.toString())
          .join(""),
      ) > 65_536
    )
      throw invalid();
    const events = root.getAllSubcomponents("vevent");
    if (
      root.name !== "vcalendar" ||
      !events.length ||
      events.length > 500 ||
      root.hasProperty("method") ||
      events.some(
        (e) =>
          e.getFirstPropertyValue("uid") !== uid ||
          e.getFirstProperty("recurrence-id")?.getParameter("range") ||
          e.getAllProperties("rdate").some((p) => p.type === "period"),
      )
    )
      throw invalid();
    bindCalendarTimezones(root);
    for (const e of events) {
      if (
        ["uid", "recurrence-id", "dtstart", "dtend", "duration", "sequence"].some(
          (k) => e.getAllProperties(k).length > 1,
        )
      )
        throw invalid();
      for (const name of ["dtstart", "dtend", "recurrence-id"]) {
        const id = e.getFirstProperty(name)?.getParameter("tzid");
        if (id && !timeZoneSchema.safeParse(id).success) throw invalid();
      }
    }
    const identities = events
      .filter((e) => e.hasProperty("recurrence-id"))
      .map((e) => {
        const time = e.getFirstPropertyValue("recurrence-id");
        if (!(time instanceof ICAL.Time)) throw invalid();
        return recurrenceKey(time);
      });
    if (new Set(identities).size !== identities.length) throw invalid();
    const masters = events.filter((e) => !e.hasProperty("recurrence-id"));
    if (
      masters.length !== 1 ||
      !masters[0].hasProperty("dtstart") ||
      (events.length > 1 && !new ICAL.Event(masters[0]).isRecurring())
    )
      throw invalid();
    return {
      root,
      events,
      master: masters[0],
      recurring: events.length > 1 || masters[0].hasProperty("rrule") || masters[0].hasProperty("rdate"),
      hasGuests: events.some((e) => e.hasProperty("attendee") || e.hasProperty("organizer")),
    };
  } catch {
    throw invalid();
  }
}
export function calDAVRuleEditable(master: ICAL.Component) {
  const properties = master.getAllProperties("rrule");
  if (properties.length !== 1 || master.hasProperty("rdate")) return false;
  const rule = (properties[0].getFirstValue() as ICAL.Recur).toJSON();
  return (
    ["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(rule.freq) &&
    Object.keys(rule).every((k) => ["freq", "interval", "byday"].includes(k.toLowerCase())) &&
    (!rule.byday || (rule.freq === "WEEKLY" && String(rule.byday) === "MO,TU,WE,TH,FR"))
  );
}
function rule(value: NonNullable<Create["recurrence"]>) {
  return ICAL.Recur.fromString(
    `FREQ=${({ DAY: "DAILY", WEEKDAY: "WEEKLY", WEEK: "WEEKLY", MONTH: "MONTHLY", YEAR: "YEARLY" } as const)[value.unit]};INTERVAL=${value.interval}${value.unit === "WEEKDAY" ? ";BYDAY=MO,TU,WE,TH,FR" : ""}`,
  );
}
function stamp(component: ICAL.Component, created = false, now = new Date()) {
  const time = ICAL.Time.fromJSDate(now, true);
  component.updatePropertyWithValue("dtstamp", time);
  component.updatePropertyWithValue("last-modified", time);
  const sequence = Number(component.getFirstPropertyValue("sequence") ?? 0);
  if (!Number.isSafeInteger(sequence) || sequence < 0) throw invalid();
  component.updatePropertyWithValue("sequence", created ? 0 : sequence + 1);
}
function setTime(component: ICAL.Component, name: string, time: ICAL.Time, tzid?: string) {
  component.removeAllProperties(name);
  const property = new ICAL.Property(name);
  property.setValue(time);
  if (tzid && !time.isDate) property.setParameter("tzid", tzid);
  component.addProperty(property);
}
function times(component: ICAL.Component, input: MeetingTime, basis?: ICAL.Property | null) {
  const interval = meetingInterval(input, true);
  const tzid = basis?.getParameter("tzid");
  const floating =
    basis &&
    !tzid &&
    !(basis.getFirstValue() as ICAL.Time).isDate &&
    (basis.getFirstValue() as ICAL.Time).zone !== ICAL.Timezone.utcTimezone;
  for (const [name, date, wall, instant] of [
    ["dtstart", input.date, input.startTime, interval.startAt],
    ["dtend", input.endDate, input.endTime, interval.endAt],
  ] as const) {
    const time = input.allDay
      ? ICAL.Time.fromDateString(date)
      : tzid || floating
        ? ICAL.Time.fromDateTimeString(`${date}T${wall}:00`)
        : ICAL.Time.fromJSDate(instant, true);
    setTime(component, name, time, typeof tzid === "string" ? tzid : undefined);
  }
  component.removeAllProperties("duration");
}
// Compare after serialization and zone binding. A matching TZID alone does
// not mean that the server observances agree with the user's wall clock.
function verifyInterval(event: Pick<ICAL.Event, "startDate" | "endDate">, input: MeetingTime, floating: boolean) {
  const expected = meetingInterval(input, true);
  for (const [actual, date, wall, instant] of [
    [event.startDate, input.date, input.startTime, expected.startAt],
    [event.endDate, input.endDate, input.endTime, expected.endAt],
  ] as const) {
    const key = input.allDay
      ? "date:" + date
      : floating
        ? "floating:" + date + "T" + wall + ":00"
        : "instant:" + instant.getTime() / 1000;
    if (recurrenceKey(actual) !== key) throw invalid();
  }
}
function displayedTimeUnchanged(component: ICAL.Component, input: MeetingTime) {
  const event = new ICAL.Event(component),
    start = event.startDate,
    end = event.endDate;
  if (start.isDate !== Boolean(input.allDay)) return false;
  if (start.isDate) return start.toString() === input.date && end.toString() === input.endDate;
  const property = component.getFirstProperty("dtstart")!;
  const floating = !property.getParameter("tzid") && !String(property.toJSON()[3]).endsWith("Z");
  const wall = (t: ICAL.Time) =>
    floating
      ? { date: t.toString().slice(0, 10), time: t.toString().slice(11, 16) }
      : meetingWallTime(new Date(t.toUnixTime() * 1000), input.timeZone);
  const a = wall(start),
    b = wall(end);
  return a.date === input.date && a.time === input.startTime && b.date === input.endDate && b.time === input.endTime;
}
function fields(component: ICAL.Component, input: Create | Mutation, fallback?: ICAL.Component) {
  const displayedTitle =
    String(component.getFirstPropertyValue("summary") ?? fallback?.getFirstPropertyValue("summary") ?? "")
      .trim()
      .slice(0, 200)
      .trim() || "Без названия";
  if ("title" in input && input.title !== undefined && (!("action" in input) || input.title !== displayedTitle))
    component.updatePropertyWithValue("summary", input.title);
  if (!("details" in input) || !input.details) return;
  // Attendees/PARTSTAT/organizer are never sourced from client form fields.
  const d = input.details;
  const source = (property: string) =>
    String(component.getFirstPropertyValue(property) ?? fallback?.getFirstPropertyValue(property) ?? "");
  const displayed = normalizeEventDetails({
    description: source("description"),
    location: source("location"),
    callUrl: source("conference"),
    transparency: source("transp"),
  });
  for (const [property, value, before] of [
    ["description", d.description ?? "", displayed?.description ?? ""],
    ["location", d.location ?? "", displayed?.location ?? ""],
    ["conference", d.callUrl ?? "", displayed?.callUrl ?? ""],
    ["transp", d.transparency, displayed?.transparency],
  ] as const) {
    // Full source may exceed display limits or contain unsupported conference
    // schemes. A form round trip must not silently discard that information.
    if ("action" in input && input.changedFields && !input.changedFields.some((name) => name === property)) continue;
    if (value !== undefined && value !== before) component.updatePropertyWithValue(property, value);
  }
}
export function createCalDAVObject(input: Create, uid: string, proof: string, timezone?: string, at?: number) {
  if (input.details?.participants) throw new MeetingError("Создание приглашений CalDAV пока недоступно.", 422);
  const root = new ICAL.Component("vcalendar");
  root.addPropertyWithValue("version", "2.0");
  root.addPropertyWithValue("prodid", "-//Plumb//Calendar//RU");
  const event = new ICAL.Component("vevent");
  root.addSubcomponent(event);
  event.addPropertyWithValue("uid", uid);
  let basis: ICAL.Property | undefined;
  if (!input.allDay && input.timeZone !== "UTC") {
    let definition: ICAL.Component | undefined;
    if (timezone) {
      const zones = new ICAL.Component(ICAL.parse(timezone));
      definition = (zones.name === "vtimezone" ? [zones] : zones.getAllSubcomponents("vtimezone")).find(
        (z) => z.getFirstPropertyValue("tzid") === input.timeZone,
      );
    }
    if (!definition) {
      try {
        definition = calDAVTimezone(input.timeZone, Number(input.date.slice(0, 4)));
      } catch {
        /* Unsupported historic/irregular zone: fail closed below. */
      }
    }
    if (definition) {
      root.addSubcomponent(clone(definition));
      basis = new ICAL.Property("dtstart");
      basis.setParameter("tzid", input.timeZone);
    }
  }
  // A recurring wall time needs the server's VTIMEZONE. Guessing a DST rule or
  // silently converting an indefinite series to fixed UTC would lose semantics.
  if (!input.allDay && input.recurrence && input.timeZone !== "UTC" && !basis)
    throw new MeetingError("Для повторения выберите UTC или часовой пояс, опубликованный CalDAV-сервером.", 422);
  times(event, input, basis);
  fields(event, input);
  if (input.recurrence) event.addPropertyWithValue("rrule", rule(input.recurrence));
  stamp(event, true, at ? new Date(at) : undefined);
  root.updatePropertyWithValue("x-plumb-operation", proof);
  const result = root.toString() + "\r\n";
  // Never dispatch a resource that our confirmed-state reader cannot project.
  const verified = calDAVObject(result, uid);
  verifyInterval(new ICAL.Event(verified.master), input, false);
  try {
    if (
      !normalizeICalendar(
        [result],
        { id: "preflight", name: "", primary: false },
        input.date,
        input.timeZone,
        "",
        addCalendarDaysToDateKey(input.date, 7),
      ).length
    )
      throw invalid();
  } catch {
    throw invalid();
  }
  return result;
}
export function mutateCalDAVObject(
  body: string,
  input: Mutation,
  target: {
    uid: string;
    identity: string;
    scope: "instance" | "series";
    proof: string;
    stamp?: number;
    timeZone?: string;
  },
) {
  const { root, events, master, recurring, hasGuests } = calDAVObject(body, target.uid);
  if (recurring && target.scope === "series" && input.action === "move" && input.seriesTimeChanged) {
    const start = master.getFirstPropertyValue("dtstart") as ICAL.Time;
    const rules = master.getAllProperties("rrule");
    if (
      events.length !== 1 ||
      master.hasProperty("rdate") ||
      master.hasProperty("exdate") ||
      rules.length !== 1 ||
      !["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes((rules[0].getFirstValue() as ICAL.Recur).freq) ||
      /(?:^|;)(?:BYHOUR|BYMINUTE|BYSECOND)=/i.test(String(rules[0].getFirstValue())) ||
      start.isDate !== Boolean(input.allDay)
    ) {
      throw new MeetingError(
        "Время сложной серии с исключениями меняется в исходном календаре. Здесь можно изменить отдельный экземпляр или сведения всей серии.",
        422,
      );
    }
  }
  if (hasGuests && !input.acknowledgeGuests)
    throw new MeetingError(
      "Изменение может уведомить гостей через CalDAV-сервер. Подтвердите действие в форме встречи.",
      422,
    );
  const [uid, key] = z.tuple([z.string(), z.string().nullable()]).parse(JSON.parse(target.identity));
  if (uid !== target.uid || (recurring && !key)) throw invalid();
  let event = master;
  if (recurring && target.scope === "instance") {
    event = events.find((e) => {
      const t = e.getFirstPropertyValue("recurrence-id");
      return t instanceof ICAL.Time && recurrenceKey(t) === key;
    })!;
    if (!event) {
      const start = master.getFirstPropertyValue("dtstart") as ICAL.Time;
      if (!(start instanceof ICAL.Time)) throw invalid();
      let original: ICAL.Time;
      if (key!.startsWith("date:")) original = ICAL.Time.fromDateString(key!.slice(5));
      else if (key!.startsWith("floating:")) original = ICAL.Time.fromDateTimeString(key!.slice(9));
      else if (key!.startsWith("instant:") && Number.isFinite(Number(key!.slice(8))))
        original = ICAL.Time.fromJSDate(new Date(Number(key!.slice(8)) * 1000), true).convertToZone(start.zone);
      else throw invalid();
      // Exact iterator membership prevents invented recurrence exceptions.
      const iterator = calendarRecurrenceIterator(new ICAL.Event(master));
      let found = false;
      for (let count = 0; count < 100_000; count++) {
        const slot = iterator.next();
        if (!slot || slot.compare(original) > 0) break;
        if (slot.compare(original) === 0) {
          found = true;
          break;
        }
      }
      if (!found || recurrenceKey(original) !== key) throw invalid();
      const occurrence = new ICAL.Event(master).getOccurrenceDetails(original);
      event = clone(master);
      for (const property of ["rrule", "rdate", "exdate"]) event.removeAllProperties(property);
      setTime(
        event,
        "recurrence-id",
        original,
        master.getFirstProperty("dtstart")?.getParameter("tzid") as string | undefined,
      );
      setTime(
        event,
        "dtstart",
        occurrence.startDate,
        master.getFirstProperty("dtstart")?.getParameter("tzid") as string | undefined,
      );
      if (!event.hasProperty("duration"))
        setTime(
          event,
          "dtend",
          occurrence.endDate,
          master.getFirstProperty("dtend")?.getParameter("tzid") as string | undefined,
        );
      root.addSubcomponent(event);
    }
  }
  let expected: MeetingTime | undefined;
  const before = new ICAL.Event(event);
  const floating = !before.startDate.isDate && before.startDate.zone === ICAL.Timezone.localTimezone;
  const original = [recurrenceKey(before.startDate), recurrenceKey(before.endDate)];
  if (input.action === "delete") {
    if (!recurring || target.scope === "series") throw invalid();
    event.updatePropertyWithValue("status", "CANCELLED");
  } else if (input.action === "recurrence") {
    if (!recurring || !input.recurrence || target.scope !== "series" || !calDAVRuleEditable(master)) throw invalid();
    master.updatePropertyWithValue("rrule", rule(input.recurrence));
  } else {
    fields(event, input, master);
    if (input.seriesTimeChanged && !displayedTimeUnchanged(event, input)) {
      let value = input;
      if (recurring && target.scope === "series") {
        const anchor = master.getFirstPropertyValue("dtstart") as ICAL.Time;
        const date = parseDateKey(anchor.toString().slice(0, 10));
        value = {
          ...input,
          date,
          endDate: addCalendarDaysToDateKey(date, calendarDayDifference(input.date, input.endDate)),
        };
      }
      expected = value;
      const property = event.getFirstProperty("dtstart");
      // Preserve the source's TZID/floating basis. UI wall values use its zone.
      const tzid = property?.getParameter("tzid");
      if (typeof tzid === "string" && tzid !== value.timeZone) {
        const i = meetingInterval(value, true),
          start = meetingWallTime(i.startAt, tzid),
          end = meetingWallTime(i.endAt, tzid);
        value = {
          ...value,
          date: start.date,
          startTime: start.time,
          endDate: end.date,
          endTime: end.time,
          timeZone: tzid,
        };
      }
      times(event, value, property);
    }
  }
  stamp(event, false, target.stamp ? new Date(target.stamp) : undefined);
  root.updatePropertyWithValue("x-plumb-operation", target.proof);
  const result = root.toString() + "\r\n";
  const verified = calDAVObject(result, target.uid);
  const changed =
    event === master
      ? verified.master
      : verified.events.find((e) => {
          const id = e.getFirstPropertyValue("recurrence-id");
          return id instanceof ICAL.Time && recurrenceKey(id) === key;
        });
  if (!changed) throw invalid();
  if (expected) verifyInterval(new ICAL.Event(changed), expected, floating);
  else {
    const actual = new ICAL.Event(changed);
    if (recurrenceKey(actual.startDate) !== original[0] || recurrenceKey(actual.endDate) !== original[1])
      throw invalid();
  }
  return result;
}

export function writeFlags(body: string, uid: string) {
  const { root, master, hasGuests, recurring } = calDAVObject(body, uid);
  const rule = calDAVRuleEditable(master) ? (master.getFirstPropertyValue("rrule") as ICAL.Recur) : undefined;
  const unit = rule?.parts.BYDAY
    ? "WEEKDAY"
    : rule
      ? ({ DAILY: "DAY", WEEKLY: "WEEK", MONTHLY: "MONTH", YEARLY: "YEAR" } as Record<string, string>)[rule.freq]
      : undefined;
  return {
    proof:
      root.getAllProperties("x-plumb-operation").length === 1
        ? root.getFirstPropertyValue("x-plumb-operation")
        : undefined,
    hasGuests,
    recurring,
    rule: rule
      ? {
          version: 1,
          unit,
          interval: rule.interval,
          startDate: String(master.getFirstPropertyValue("dtstart")).slice(0, 10),
        }
      : null,
  };
}

export function prepareWrite(raw: string) {
  const { body, input, target, timezone, slots } = JSON.parse(raw);
  if (!body)
    return JSON.stringify({
      body: createCalDAVObject(meetingCreateSchema.parse(input), target.uid, target.proof, timezone, target.stamp),
    });
  const mutation = change.parse(input);
  if (mutation.action === "move" && mutation.details?.participants) throw invalid();
  const flags = writeFlags(body, target.uid);
  if (flags.hasGuests && !mutation.acknowledgeGuests) return JSON.stringify({ problem: "guests" });
  if (!flags.recurring && target.scope === "series") throw invalid();
  if (mutation.action === "delete" && (!flags.recurring || target.scope === "series"))
    return JSON.stringify({ delete: true });
  const result = mutateCalDAVObject(body, mutation, target);
  const { master } = calDAVObject(result, target.uid);
  const remap: [string, string][] = [];
  if (flags.recurring && target.scope === "series" && mutation.action === "move" && mutation.seriesTimeChanged) {
    // Pair original slots in iterator order, including distant materialized dates.
    const before = calendarRecurrenceIterator(new ICAL.Event(calDAVObject(body, target.uid).master));
    const updated = new ICAL.Event(master);
    const after = calendarRecurrenceIterator(updated);
    const remaining = new Set<string>(slots);
    if (!remaining.has(target.identity)) throw invalid();
    for (let i = 0; i < 100000 && remaining.size; i++) {
      const a = before.next(),
        b = after.next();
      if (!a || !b || a.toString().slice(0, 10) !== b.toString().slice(0, 10)) throw invalid();
      const old = JSON.stringify([target.uid, recurrenceKey(a)]);
      if (old === target.identity) {
        // The selected slot and the anchor can be on opposite sides of DST.
        const date = parseDateKey(a.toString().slice(0, 10));
        verifyInterval(
          updated.getOccurrenceDetails(b),
          {
            ...mutation,
            date,
            endDate: addCalendarDaysToDateKey(date, calendarDayDifference(mutation.date, mutation.endDate)),
          },
          a.zone === ICAL.Timezone.localTimezone,
        );
      }
      if (remaining.delete(old)) remap.push([old, JSON.stringify([target.uid, recurrenceKey(b)])]);
    }
    if (remaining.size || new Set(remap.map((p) => p[1])).size !== remap.length) throw invalid();
  }
  return JSON.stringify({ body: result, remap });
}
