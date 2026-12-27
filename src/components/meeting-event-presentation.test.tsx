import { setLanguage } from "@/i18n";
import { beforeEach, afterEach, expect, it } from "vitest";
import { meetingDetailTime, meetingEventTime } from "./meeting-event-presentation";
import { parseDateKey } from "@/lib/date";
beforeEach(() => setLanguage("ru"));
afterEach(() => setLanguage("en"));
const event = {
  noteId: null,
  location: "",
  description: "",
  importKey: null,
  id: "demo",
  title: "Встреча",
  start: "2026-11-19T10:00:00+03:00",
  end: "2026-11-19T11:00:00+03:00",
  allDay: false,
  calendarId: "demo",
  calendarName: "Демо",
};
it("formats an explicit zone independently of the device, including civil-day boundaries", () => {
  expect(meetingEventTime(event, parseDateKey("2026-11-19"), "Europe/Moscow")).toBe("10:00–11:00");
  expect(meetingEventTime(event, parseDateKey("2026-11-19"), "UTC")).toBe("07:00–08:00");
  expect(meetingEventTime(event, parseDateKey("2026-11-18"), "Pacific/Honolulu")).toBe("21:00–22:00");
});

it("shows one date for a same-day meeting and both dates across midnight", () => {
  expect(meetingDetailTime(event, "Europe/Moscow")).toEqual({
    dateTime: "19 ноября, 10:00–11:00",
    secondary: "60 минут · UTC+3",
  });
  expect(
    meetingDetailTime(
      { ...event, start: "2026-11-25T23:30:00+03:00", end: "2026-11-26T01:00:00+03:00" },
      "Europe/Moscow",
    ),
  ).toEqual({ dateTime: "25 ноября, 23:30 — 26 ноября, 01:00", secondary: "90 минут · UTC+3" });
});

it("formats the inclusive last day of an all-day event", () => {
  const allDay = { ...event, allDay: true, start: "2026-11-25" };
  expect(meetingDetailTime({ ...allDay, end: "2026-11-26" }, "UTC")).toEqual({ dateTime: "25 ноября · Весь день" });
  expect(meetingDetailTime({ ...allDay, end: "2026-11-28" }, "Pacific/Honolulu")).toEqual({
    dateTime: "25–27 ноября · Весь день",
  });
});

it("uses actual elapsed minutes and UTC offsets on both sides of a clock change", () => {
  expect(
    meetingDetailTime({ ...event, start: "2026-03-29T00:30:00Z", end: "2026-03-29T01:15:00Z" }, "Europe/Berlin"),
  ).toEqual({ dateTime: "29 марта, 01:30–03:15", secondary: "45 минут · UTC+1 → UTC+2" });
});
