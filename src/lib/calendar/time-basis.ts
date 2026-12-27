import { z } from "zod";
import { calendarTimeOffset } from "./timezone";

/** RFC5545 floating wall time: first fold instant, preceding gap offset. */
export function floatingInstant(raw: string, zone: string) {
  z.iso.datetime({ local: true }).parse(raw);
  if (/[zZ]|[+-]\d\d:\d\d$/.test(raw)) throw new Error("Floating time requires local basis");
  const wall = new Date(raw + "Z");
  const offset = calendarTimeOffset(zone)({
    year: wall.getUTCFullYear(),
    month: wall.getUTCMonth() + 1,
    day: wall.getUTCDate(),
    hour: wall.getUTCHours(),
    minute: wall.getUTCMinutes(),
    second: wall.getUTCSeconds(),
  });
  return new Date(wall.getTime() - offset * 1000);
}
