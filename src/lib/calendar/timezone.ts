declare const nativeOffset: ((name: string, wall: string, strict: boolean) => number) | undefined;
type CalendarWallTime = { year: number; month: number; day: number; hour: number; minute: number; second: number };
function wallNumber(time: CalendarWallTime): number {
  const date = new Date(0);
  date.setUTCFullYear(time.year, time.month - 1, time.day);
  date.setUTCHours(time.hour, time.minute, time.second, 0);
  return date.getTime();
}

// Shared IANA resolution for calendar wall times. Ambiguous times choose the
// first instant; times in a DST gap use the preceding offset (RFC5545).
export function calendarTimeOffset(name: string, strict = false): (time: CalendarWallTime) => number {
  if (typeof nativeOffset !== "undefined") {
    const resolve = (time: CalendarWallTime) => {
      const wall = wallNumber(time);
      const instant = nativeOffset(name, new Date(wall).toISOString().slice(0, 19), strict);
      if (!Number.isFinite(instant)) throw Error("Invalid time zone");
      return (wall - instant) / 1000;
    };
    resolve({ year: 2000, month: 1, day: 1, hour: 0, minute: 0, second: 0 });
    return resolve;
  }
  const formatter = new Intl.DateTimeFormat("en", {
    timeZone: name,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const localNumber = (instant: number) => {
    const parts = formatter.formatToParts(instant);
    const get = (type: string) => Number(parts.find((part) => part.type === type)!.value);
    return wallNumber({
      year: get("year"),
      month: get("month"),
      day: get("day"),
      hour: get("hour"),
      minute: get("minute"),
      second: get("second"),
    });
  };
  return (time) => {
    const wall = wallNumber(time);
    const offsets = [...new Set([-86400000, 0, 86400000].map((shift) => localNumber(wall + shift) - (wall + shift)))];
    const candidates = offsets.map((offset) => ({
      offset,
      instant: wall - offset,
      difference: localNumber(wall - offset) - wall,
    }));
    if (strict && candidates.filter((item) => item.difference === 0).length !== 1)
      throw Error("Ambiguous or missing local time");
    const exact = candidates.filter((item) => item.difference === 0).sort((a, b) => a.instant - b.instant)[0];
    const gap = candidates.filter((item) => item.difference > 0).sort((a, b) => a.difference - b.difference)[0];
    if (!exact && !gap) throw new Error("Invalid local time");
    return (exact ?? gap).offset / 1000;
  };
}
