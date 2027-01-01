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
it("projects an acknowledged simple Yandex create with verified server metadata", () => {
  const { body: sent } = change("", base);
  const received = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Yandex//Calendar//EN",
    "CALSCALE:GREGORIAN",
    "BEGIN:VTIMEZONE",
    "TZID:Etc/UTC",
    "TZURL:http://tzurl.org/zoneinfo/Etc/UTC",
    "X-LIC-LOCATION:Etc/UTC",
    "BEGIN:STANDARD",
    "TZOFFSETFROM:+0000",
    "TZOFFSETTO:+0000",
    "TZNAME:UTC",
    "DTSTART:16010101T000000",
    "RDATE:16010101T000000",
    "END:STANDARD",
    "END:VTIMEZONE",
    "BEGIN:VEVENT",
    "DTSTART:20260328T090000Z",
    "DTEND:20260328T100000Z",
    "SUMMARY:Meeting",
    "UID:test",
    "SEQUENCE:0",
    "DTSTAMP:20260327T120000Z",
    "CREATED:20260327T120000Z",
    "URL:https://calendar.yandex.ru/event?event_id=1234",
    "TRANSP:OPAQUE",
    "CATEGORIES:Synthetic calendar",
    "ORGANIZER;CN=Owner:mailto:owner@example.test",
    "LAST-MODIFIED:20260327T120000Z",
    "CLASS:PRIVATE",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  const accept = (body: string, yandexCreate = sent, login = "owner@example.test") =>
    JSON.parse(
      projectWrite(JSON.stringify({ body, uid, proof: target.proof, date: time.date, login, slots: [], yandexCreate })),
    );
  const projected = accept(received).rows;
  expect(projected).toMatchObject([
    { title: "Meeting", start: "2026-03-28T09:00:00.000Z", end: "2026-03-28T10:00:00.000Z" },
  ]);
  expect(projected[0].htmlLink).toBeFalsy();
  expect(JSON.stringify(projected)).not.toContain("owner@example.test");
  expect(() => project(received)).toThrow();
  for (const [from, to] of [
    ["UID:test", "UID:other"],
    ["SUMMARY:Meeting", "SUMMARY:Edited"],
    ["SUMMARY:Meeting", "SUMMARY:Meeting\r\nSUMMARY:Other"],
    ["DTEND:20260328T100000Z", "DTEND:20260328T100001Z"],
    ["DTSTART:20260328T090000Z", "DTSTART:20260328T090000"],
    ["SEQUENCE:0", "SEQUENCE:1"],
    ["TRANSP:OPAQUE", "TRANSP:TRANSPARENT"],
    ["CLASS:PRIVATE", "CLASS:PUBLIC"],
    ["TZOFFSETTO:+0000", "TZOFFSETTO:+0300"],
    ["ORGANIZER;CN=Owner:mailto:owner@example.test", "ORGANIZER;CN=Owner:mailto:other@example.test"],
    ["URL:https://calendar.yandex.ru/event?event_id=1234", "URL:https://other.example.test/event?event_id=1234"],
    ["END:VEVENT", "ATTENDEE:mailto:guest@example.test\r\nEND:VEVENT"],
    ["END:VEVENT", "RRULE:FREQ=DAILY\r\nEND:VEVENT"],
    ["END:VEVENT", "LOCATION:Other\r\nEND:VEVENT"],
    ["END:VEVENT", "DESCRIPTION:Other\r\nEND:VEVENT"],
    ["END:VEVENT", "X-EXTRA:Other\r\nEND:VEVENT"],
  ]) {
    expect(() => accept(received.replace(from, to)), from).toThrow();
  }
  const { body: rich } = change("", { ...base, details: { description: "Agenda" } });
  expect(() => accept(received, rich)).toThrow();
  expect(() => accept(received, sent, "other@example.test")).toThrow();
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

const berlin = { ...move, seriesTimeChanged: true, timeZone: "Europe/Berlin", startTime: "11:00", endTime: "12:30" };
const mismatch = event("DTSTART;TZID=Europe/Berlin:20260328T090027\r\nDURATION:PT1H").replace(
  "BEGIN:VEVENT",
  "BEGIN:VTIMEZONE\r\nTZID:Europe/Berlin\r\nBEGIN:STANDARD\r\nDTSTART:19700101T000000\r\nTZOFFSETFROM:+0500\r\nTZOFFSETTO:+0500\r\nEND:STANDARD\r\nEND:VTIMEZONE\r\nBEGIN:VEVENT",
);
it("rejects a server-defined Berlin offset on move, resize, exception and series retime", () => {
  expect(() => change(mismatch, berlin)).toThrow();
  expect(() => change(mismatch, { ...berlin, startTime: "05:00" })).toThrow();
  const series = mismatch.replace("END:VEVENT", "RRULE:FREQ=DAILY;COUNT=4\r\nEND:VEVENT");
  const key = JSON.stringify([uid, "instant:" + Date.parse("2026-03-29T04:00:27Z") / 1000]);
  for (const scope of ["instance", "series"]) expect(() => change(series, berlin, key, scope)).toThrow();
});
it("keeps server zone and seconds on detail edits", () => {
  const { body } = change(mismatch, {
    ...move,
    title: "Edited",
    details: { location: "Office", description: "Agenda", callUrl: "https://example.test/room" },
  });
  expect(body).toContain("TZOFFSETTO:+0500");
  expect(project(body)[0]).toMatchObject({
    title: "Edited",
    start: "2026-03-28T04:00:27.000Z",
    end: "2026-03-28T05:00:27.000Z",
  });
});
it.each(["2026-03-29", "2026-10-25"])("refuses a gap or fold at either endpoint on %s", (date) => {
  for (const times of [
    { startTime: "02:30", endTime: "04:00" },
    { startTime: "01:30", endTime: "02:30" },
  ]) {
    const value = { date, endDate: date, ...times, timeZone: berlin.timeZone };
    expect(() => change(event("DTSTART:20260328T090000Z\r\nDURATION:PT1H"), { ...berlin, ...value })).toThrow();
    expect(() => change("", { ...base, ...value })).toThrow();
  }
});
it("checks the anchored master and the original exception key across DST", () => {
  const source = event("DTSTART;TZID=Europe/Berlin:20260328T090000\r\nDURATION:PT1H\r\nRRULE:FREQ=DAILY;COUNT=4");
  const key = JSON.stringify([uid, "instant:" + Date.parse("2026-03-29T07:00:00Z") / 1000]);
  const input = { ...berlin, date: "2026-03-29", endDate: "2026-03-29" };
  const series = change(source, input, key, "series");
  expect(project(series.body)[0]).toMatchObject({ start: "2026-03-28T10:00:00.000Z", end: "2026-03-28T11:30:00.000Z" });
  expect(project(series.body)[1].start).toBe("2026-03-29T09:00:00.000Z");
  const single = change(source, input, key);
  expect(project(single.body).find((row: { sourceInstanceId: string }) => row.sourceInstanceId === key)).toMatchObject({
    sourceInstanceId: key,
    start: "2026-03-29T09:00:00.000Z",
    end: "2026-03-29T10:30:00.000Z",
  });
});
it("keeps exclusive dates and UTC across a multi-day move", () => {
  const source = event("DTSTART:20260328T090000Z\r\nDURATION:PT1H");
  const input = { ...berlin, endDate: "2026-03-30" };
  expect(project(change(source, input).body)[0]).toMatchObject({
    start: "2026-03-28T10:00:00.000Z",
    end: "2026-03-30T10:30:00.000Z",
  });
  expect(project(change(source, { ...input, allDay: true }).body)[0]).toMatchObject({
    start: time.date,
    end: "2026-03-30",
  });
});

it("rejects drift on the selected slot even when the master agrees", () => {
  const source = mismatch.replaceAll("+0500", "+0100").replace("END:VEVENT", "RRULE:FREQ=DAILY;COUNT=4\r\nEND:VEVENT");
  const key = JSON.stringify([uid, "instant:" + Date.parse("2026-03-29T08:00:27Z") / 1000]);
  expect(() => change(source, { ...berlin, date: "2026-03-29", endDate: "2026-03-29" }, key, "series")).toThrow();
});
it("retimes after the autumn change using winter offsets", () => {
  const source = event("DTSTART;TZID=Europe/Berlin:20260328T090000\r\nDURATION:PT1H");
  const body = change(source, { ...berlin, date: "2026-10-25", endDate: "2026-10-25" }).body;
  const { rows } = JSON.parse(
    projectWrite(JSON.stringify({ body, uid, proof: target.proof, date: "2026-10-25", login: "", slots: [] })),
  );
  expect(rows[0]).toMatchObject({ start: "2026-10-25T10:00:00.000Z", end: "2026-10-25T11:30:00.000Z" });
});
