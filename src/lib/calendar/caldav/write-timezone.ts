declare const nativeOffsetAt: ((name: string, at: number) => number) | undefined;
import ICAL from "ical.js";

/** Serialize the runtime IANA rules as RFC5545 observances. Only a fixed offset
 * or a stable annual rule is inferred; verify a full Gregorian weekday cycle.
 * Politically irregular zones require an authoritative server VTIMEZONE. */
export function calDAVTimezone(name: string, anchorYear: number): ICAL.Component | undefined {
  const root = new ICAL.Component("vtimezone");
  root.addPropertyWithValue("tzid", name);
  const formatter =
    typeof nativeOffsetAt === "function"
      ? undefined
      : new Intl.DateTimeFormat("en", { timeZone: name, timeZoneName: "longOffset" });
  const offset = (at: number) => {
    if (typeof nativeOffsetAt === "function") return nativeOffsetAt(name, at);
    const text = formatter!.formatToParts(at).find((p) => p.type === "timeZoneName")!.value;
    const match = text.match(/^GMT([+-])(\d{2}):(\d{2})(?::(\d{2}))?$/);
    if (text === "GMT") return 0;
    if (!match) throw new Error("Invalid timezone offset");
    return (match[1] === "+" ? 1 : -1) * (Number(match[2]) * 3600 + Number(match[3]) * 60 + Number(match[4] ?? 0));
  };
  const start = Date.UTC(anchorYear - 1, 0, 1),
    end = Date.UTC(anchorYear + 28, 0, 1);
  const groups = new Map<
    string,
    { from: number; to: number; wall: Date; month: number; day: string; years: Set<number> }
  >();
  let before = offset(start);
  for (let at = start + 86400000; at <= end; at += 86400000) {
    const after = offset(at);
    if (after === before) continue;
    let low = at - 86400000,
      high = at;
    while (high - low > 1000) {
      const middle = Math.floor((high + low) / 2000) * 1000;
      if (offset(middle) === before) low = middle;
      else high = middle;
    }
    const wall = new Date(high + before * 1000),
      year = wall.getUTCFullYear(),
      month = wall.getUTCMonth() + 1;
    const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const ordinal = wall.getUTCDate() + 7 > last ? -1 : Math.ceil(wall.getUTCDate() / 7);
    const day = `${ordinal}${["SU", "MO", "TU", "WE", "TH", "FR", "SA"][wall.getUTCDay()]}`;
    const key = JSON.stringify([before, after, month, day, wall.toISOString().slice(11, 19)]);
    const group = groups.get(key) ?? { from: before, to: after, wall, month, day, years: new Set<number>() };
    group.years.add(year);
    groups.set(key, group);
    before = after;
  }
  const add = (from: number, to: number, wall: Date, rule?: string) => {
    const c = new ICAL.Component(to > from ? "daylight" : "standard");
    c.addPropertyWithValue("dtstart", ICAL.Time.fromDateTimeString(wall.toISOString().slice(0, 19)));
    const utcOffset = (seconds: number) =>
      ICAL.UtcOffset.fromString(
        `${seconds < 0 ? "-" : "+"}${String(Math.floor(Math.abs(seconds) / 3600)).padStart(2, "0")}:${String(Math.floor(Math.abs(seconds) / 60) % 60).padStart(2, "0")}`,
      );
    if (from % 60 || to % 60) throw new Error("Unsupported historical offset");
    c.addPropertyWithValue("tzoffsetfrom", utcOffset(from));
    c.addPropertyWithValue("tzoffsetto", utcOffset(to));
    if (rule) c.addPropertyWithValue("rrule", ICAL.Recur.fromString(rule));
    root.addSubcomponent(c);
  };
  if (!groups.size) add(before, before, new Date(start));
  else {
    if (groups.size !== 2 || [...groups.values()].some((g) => g.years.size !== 29)) return undefined;
    for (const g of groups.values()) add(g.from, g.to, g.wall, `FREQ=YEARLY;BYMONTH=${g.month};BYDAY=${g.day}`);
  }
  return root;
}
