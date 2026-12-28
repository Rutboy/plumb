import { it, expect } from "vitest";
import { prepareWrite, writeFlags, calDAVObject } from "./write-ical";
import { projectWrite } from "../ics/engine";
const uid = "test";
const time = {
  date: "2026-03-28",
  endDate: "2026-03-28",
  startTime: "09:00",
  endTime: "10:00",
  timeZone: "UTC",
  allDay: false,
};
const base = { ...time, title: "Meeting", requestId: "697b641e-6b40-43a8-9d26-20f826143837" };
const recurrence = { version: 1, unit: "DAY", interval: 1, startDate: time.date };
const target = { uid, proof: "nonce", identity: JSON.stringify([uid, null]), scope: "instance" };
const event = (lines: string) =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:test", lines, "END:VEVENT", "END:VCALENDAR"].join("\r\n");
const change = (body: string, input: object, identity = target.identity, scope = "instance", slots = [identity]) =>
  JSON.parse(prepareWrite(JSON.stringify({ body, input, target: { ...target, identity, scope }, slots })));
const move = { ...time, action: "move", seriesTimeChanged: false, acknowledgeGuests: false };
function project(body: string, slots: string[] = []) {
  return JSON.parse(projectWrite(JSON.stringify({ body, uid, proof: target.proof, date: time.date, login: "", slots })))
    .rows;
}
it("creates exclusive multi-day dates and validates proof on server-normalized GET", () => {
  const { body } = change("", {
    ...base,
    allDay: true,
    endDate: "2026-03-31",
    details: { location: "Office", description: "Agenda", callUrl: "https://example.test/room" },
  });
  expect(project(body.replace("SUMMARY:Meeting", "SUMMARY:Provider"))[0]).toMatchObject({
    title: "Provider",
    start: time.date,
    end: "2026-03-31",
    details: { location: "Office", description: "Agenda", callUrl: "https://example.test/room" },
  });
  expect(() => project(body.replace("nonce", "other"))).toThrow();
});
it("creates a zoned series across DST without changing its local time", () => {
  const { body } = change("", { ...base, timeZone: "Europe/Berlin", recurrence });
  expect(body).toContain("BEGIN:VTIMEZONE");
  const rows = project(body);
  expect(rows[0].start).toBe("2026-03-28T08:00:00.000Z");
  expect(rows[1].start).toBe("2026-03-29T07:00:00.000Z");
  expect(() =>
    change("", { ...base, date: "2026-03-29", endDate: "2026-03-29", startTime: "02:30", timeZone: "Europe/Berlin" }),
  ).toThrow();
});
it("keeps the original floating slot on repeated moves and cancels just that slot", () => {
  const source = event("DTSTART:20260328T090027\r\nDURATION:PT1H\r\nRRULE:FREQ=DAILY;COUNT=4");
  const key = JSON.stringify([uid, "floating:2026-03-29T09:00:27"]);
  const first = change(
    source,
    { ...move, startTime: "11:00", endTime: "12:00", seriesTimeChanged: true, timeZone: "America/New_York" },
    key,
  );
  expect(first.body).toContain("RECURRENCE-ID:20260329T090027");
  const edited = change(first.body, { ...move, title: "Edited", timeZone: "Asia/Tokyo" }, key);
  expect(project(edited.body).find((row: { title: string }) => row.title === "Edited").sourceInstanceId).toBe(key);
  const cancelled = change(edited.body, { action: "delete", acknowledgeGuests: false }, key);
  expect(project(cancelled.body)).toHaveLength(3);
  expect(cancelled.body).toContain("STATUS:CANCELLED");
  expect(change(source, { action: "delete", acknowledgeGuests: false }, key, "series")).toEqual({ delete: true });
});
it("requires guest acknowledgement and preserves unedited values, exceptions and alarms", () => {
  const summary = "a".repeat(300);
  const source = event(
    [
      "DTSTART:20260328T090027Z",
      "DURATION:PT1H",
      "SUMMARY:" + summary,
      "ATTENDEE;PARTSTAT=ACCEPTED:mailto:guest@example.test",
      "ORGANIZER:mailto:owner@example.test",
      "X-PRIVATE:keep",
      "CLASS:PRIVATE",
      "TRANSP:OPAQUE",
      "CONFERENCE:sip:original",
      "SEQUENCE:2",
      "RRULE:FREQ=DAILY;COUNT=5",
      "EXDATE:20260329T090027Z",
      "BEGIN:VALARM",
      "TRIGGER:-PT15M",
      "ACTION:DISPLAY",
      "END:VALARM",
    ].join("\r\n"),
  );
  const key = JSON.stringify([uid, "instant:1774688427"]);
  expect(change(source, move, key, "series").problem).toBe("guests");
  const next = change(
    source,
    { ...move, acknowledgeGuests: true, title: summary.slice(0, 200), details: { location: "Room" } },
    key,
    "series",
  );
  const text = next.body.replace(/\r\n /g, "");
  for (const value of [
    summary,
    "SEQUENCE:3",
    "DTSTART:20260328T090027Z",
    "DURATION:PT1H",
    "ATTENDEE;PARTSTAT=ACCEPTED:mailto:guest@example.test",
    "ORGANIZER:mailto:owner@example.test",
    "X-PRIVATE:keep",
    "CLASS:PRIVATE",
    "TRANSP:OPAQUE",
    "CONFERENCE:sip:original",
    "RRULE:FREQ=DAILY;COUNT=5",
    "EXDATE:20260329T090027Z",
    "BEGIN:VALARM",
  ])
    expect(text).toContain(value);
  expect(writeFlags(source, uid).rule).toBeNull();
  expect(() => change(source, { ...move, seriesTimeChanged: true, acknowledgeGuests: true }, key, "series")).toThrow();
});
it("maps live identities on retime and refuses unsafe series edits", () => {
  const { body } = change("", { ...base, recurrence });
  const slots = project(body)
    .slice(0, 3)
    .map((row: { sourceInstanceId: string }) => row.sourceInstanceId);
  const next = change(
    body,
    { ...move, seriesTimeChanged: true, startTime: "10:00", endTime: "11:30" },
    slots[1],
    "series",
    slots,
  );
  expect(next.remap).toHaveLength(3);
  expect(project(next.body)[0].start).toBe("2026-03-28T10:00:00.000Z");
  const cadence = change(
    body,
    { action: "recurrence", acknowledgeGuests: false, recurrence: { ...recurrence, unit: "WEEK" } },
    slots[0],
    "series",
  );
  expect(cadence.body).toContain("FREQ=WEEKLY");
  for (const extra of [
    "RECURRENCE-ID:20260328T090000Z",
    "UID:other",
    "X-BIG:" + "й".repeat(50000),
    "END:VEVENT\r\nBEGIN:VEVENT\r\nUID:other\r\nDTSTART:20260328T100000Z",
  ])
    expect(() => calDAVObject(event("DTSTART:20260328T090000Z\r\n" + extra), uid)).toThrow();
});
