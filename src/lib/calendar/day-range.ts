declare const nativeMidnight: ((name: string, day: string) => number) | undefined;
import { calendarDayDifference, nextDateKey, parseDateKey, type DateKey } from "@/lib/date";
import { timeZoneSchema } from "./validation";

/** Find the first instant of a civil date, including DST changes at midnight.
 * UTC here is only a numeric search anchor, never the Journal's day identity.
 * A skipped civil date has a zero-length range. No assumption of 24-hour days.
 */
export function calendarDayRange(date: DateKey, zone: string) {
  parseDateKey(date);
  const timeZone = timeZoneSchema.parse(zone);
  if (typeof nativeMidnight !== "undefined") {
    const boundary = (day: string) => new Date(nativeMidnight(timeZone, day)).toISOString();
    return { timeMin: boundary(date), timeMax: boundary(nextDateKey(date)) };
  }
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  function dateAt(instant: number): string {
    const parts = formatter.formatToParts(instant);
    const part = (type: string) => parts.find((value) => value.type === type)!.value;
    return `${part("year").padStart(4, "0")}-${part("month")}-${part("day")}`;
  }
  function startOfDay(key: DateKey): Date {
    const [year, month, day] = key.split("-").map(Number);
    const anchor = new Date(0);
    anchor.setUTCFullYear(year, month - 1, day);
    let low = anchor.getTime() - 48 * 60 * 60 * 1000;
    let high = anchor.getTime() + 48 * 60 * 60 * 1000;
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2);
      if (dateAt(middle) < key) low = middle;
      else high = middle;
    }
    return new Date(high);
  }
  const next = nextDateKey(date);
  return { timeMin: startOfDay(date).toISOString(), timeMax: startOfDay(next).toISOString() };
}

/** One bounded provider window, preserving civil dates across DST/skipped days. */
export function calendarWindowRange(from: DateKey, to: DateKey, zone: string) {
  parseDateKey(from);
  parseDateKey(to);
  if (to <= from || calendarDayDifference(from, to) > 62)
    throw new Error("Calendar window must contain 1 to 62 civil days");
  return { timeMin: calendarDayRange(from, zone).timeMin, timeMax: calendarDayRange(to, zone).timeMin };
}
