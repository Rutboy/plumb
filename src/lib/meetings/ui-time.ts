import { Temporal } from "temporal-polyfill";
import { parseDateKey, type DateKey } from "@/lib/date";

function wallFields(value: Temporal.PlainDateTime) {
  return {
    date: parseDateKey(value.toPlainDate().toString()),
    time: value.toPlainTime().toString({ smallestUnit: "minute" }),
  };
}

function normalizeWallTime(value: Temporal.PlainDateTime, zone: string) {
  return value.toZonedDateTime(zone).toPlainDateTime();
}

export function meetingWallFields(instant: Date, zone: string) {
  return wallFields(Temporal.Instant.fromEpochMilliseconds(+instant).toZonedDateTimeISO(zone).toPlainDateTime());
}

export function defaultMeetingStart(date: DateKey, zone: string, now = new Date()) {
  const current = Temporal.Instant.fromEpochMilliseconds(+now).toZonedDateTimeISO(zone);
  let rounded = Temporal.PlainDate.from(date)
    .toPlainDateTime(current.toPlainTime())
    .round({ smallestUnit: "minute", roundingIncrement: 30, roundingMode: "ceil" });
  // The write contract resolves a repeated wall time to its first occurrence.
  if (date === current.toPlainDate().toString()) {
    while (rounded.toZonedDateTime(zone).epochMilliseconds < +now) rounded = rounded.add({ minutes: 30 });
  }
  return wallFields(normalizeWallTime(rounded, zone));
}

export function defaultMeetingEnd(date: DateKey, time: string, zone: string) {
  // Add to the resolved start instant to keep thirty elapsed minutes across a
  // forward clock change. If the wall clock repeats, use the next valid wall
  // end that the existing write contract (earlier occurrence) can represent.
  const start = Temporal.PlainDateTime.from(`${date}T${time}`).toZonedDateTime(zone);
  const end = start.add({ minutes: 30 });
  const wallEnd = end.toPlainDateTime();
  return wallFields(
    wallEnd.toZonedDateTime(zone).equals(end)
      ? wallEnd
      : normalizeWallTime(start.toPlainDateTime().add({ minutes: 30 }), zone),
  );
}

export function meetingUtcOffset(zone: string, date: DateKey, instant?: Date) {
  const offset = instant
    ? Temporal.Instant.fromEpochMilliseconds(+instant).toZonedDateTimeISO(zone).offset
    : Temporal.PlainDate.from(date).toZonedDateTime({ timeZone: zone, plainTime: "12:00" }).offset;
  const [, sign, hours, minutes] = /^([+-])(\d\d):(\d\d)/.exec(offset)!;
  return `UTC${sign === "-" ? "−" : "+"}${Number(hours)}${minutes === "00" ? "" : `:${minutes}`}`;
}
