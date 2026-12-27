// @vitest-environment node
import { describe, expect, it } from "vitest";
import { parseCalendarDocument, expandCalendarItem, calendarItemAnchor } from "./parser";

const calendar = (events: string, extras = "") =>
  `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${extras}${events}\r\nEND:VCALENDAR\r\n`;
const event = (properties: string) => `BEGIN:VEVENT\r\n${properties}\r\nEND:VEVENT`;
describe("iCalendar staging and lossless recurrence", () => {
  it("preserves descriptions as text, floating time, all-day exclusive ends and duration", () => {
    const doc = parseCalendarDocument(
      calendar(
        event(
          "UID:a\r\nSUMMARY:<img src=x onerror=alert(1)>\r\nDTSTART;VALUE=DATE:20261121\r\nDTEND;VALUE=DATE:20261124\r\nDESCRIPTION:Line 1\\nLine 2\r\nTRANSP:TRANSPARENT",
        ) +
          "\r\n" +
          event("UID:b\r\nDTSTART:20261121T100000\r\nDURATION:PT45M"),
        "X-WR-CALNAME:Personal\r\n",
      ),
      "Europe/Moscow",
    );
    expect(doc).toMatchObject({ name: "Personal", eventCount: 2, seriesCount: 0 });
    const allDay = expandCalendarItem(doc.items[0], doc.timezones, "2026-11-21", "2026-11-25", "Europe/Moscow");
    expect(allDay).toMatchObject([
      {
        start: "2026-11-21",
        end: "2026-11-24",
        details: { description: "Line 1\nLine 2", transparency: "TRANSPARENT" },
      },
    ]);
    expect(expandCalendarItem(doc.items[1], [], "2026-11-21", "2026-11-22", "Europe/Moscow")).toMatchObject([
      { start: "2026-11-21T07:00:00.000Z", end: "2026-11-21T07:45:00.000Z", sourceTime: { basis: "FLOATING" } },
    ]);
  });
  it("retains complex RFC5545 rules, DST, EXDATE, RDATE and moved/cancelled identities", () => {
    const master = event(
      "UID:series\r\nDTSTART;TZID=America/New_York:20261030T090000\r\nDTEND;TZID=America/New_York:20261030T100000\r\nRRULE:FREQ=DAILY;COUNT=5\r\nEXDATE;TZID=America/New_York:20261031T090000\r\nRDATE;TZID=America/New_York:20261108T090000",
    );
    const moved = event(
      "UID:series\r\nRECURRENCE-ID;TZID=America/New_York:20261101T090000\r\nDTSTART;TZID=America/New_York:20261102T110000\r\nDTEND;TZID=America/New_York:20261102T120000",
    );
    const cancelled = event("UID:series\r\nRECURRENCE-ID;TZID=America/New_York:20261103T090000\r\nSTATUS:CANCELLED");
    const doc = parseCalendarDocument(calendar([master, moved, cancelled].join("\r\n")), "UTC");
    expect(doc).toMatchObject({ eventCount: 1, seriesCount: 1 });
    expect(doc.range).toMatchObject({ from: "2026-10-30", to: "2026-11-08" });
    const rows = expandCalendarItem(doc.items[0], [], "2026-10-30", "2026-11-10", "UTC");
    expect(rows.map((e) => e.start)).toEqual([
      "2026-10-30T13:00:00.000Z",
      "2026-11-02T14:00:00.000Z",
      "2026-11-08T14:00:00.000Z",
      "2026-11-02T16:00:00.000Z",
    ]);
    expect(rows.at(-1)?.sourceInstanceId).toBe('["series","instant:1793541600"]');
  });
  it("deduplicates exact components, reports malformed items and never fetches attachments", () => {
    const good = event(
      "UID:a\r\nDTSTART:20261121T100000Z\r\nDTEND:20261121T110000Z\r\nATTACH:https://127.0.0.1/private",
    );
    const doc = parseCalendarDocument(calendar([good, good, event("UID:bad\r\nSUMMARY:No start")].join("\r\n")), "UTC");
    expect(doc.items).toHaveLength(1);
    expect(doc.warnings).toEqual(expect.arrayContaining(["UNSUPPORTED_ATTACHMENTS", "INVALID_EVENT"]));
    expect(doc.invalidCount).toBe(1);
    expect(() => parseCalendarDocument(calendar(event("UID:bad")), "UTC", true)).toThrow();
  });
  it("rejects malformed, oversized and excessive event documents explicitly", () => {
    for (const body of [
      "",
      "not a calendar",
      calendar(event("UID:bad")),
      "x".repeat(32 * 1024 * 1024 + 1),
      calendar(Array(5001).fill(event("UID:a\r\nDTSTART:20261121T100000Z")).join("\r\n")),
    ])
      expect(() => parseCalendarDocument(body, "UTC")).toThrow();
  });
  it("prepares an empty but valid calendar with its metadata", () => {
    expect(parseCalendarDocument(calendar("", "X-WR-CALNAME:Empty\r\n"), "UTC")).toMatchObject({
      name: "Empty",
      eventCount: 0,
      invalidCount: 0,
      range: { from: null, to: null, unbounded: false },
      items: [],
    });
    expect(parseCalendarDocument(calendar(""), "UTC", true).items).toEqual([]);
  });
  it("keeps every event at the supported calendar limit", () => {
    const document = calendar(
      Array.from({ length: 5000 }, (_, index) => event(`UID:valid-${index}\r\nDTSTART:20261121T100000Z`)).join("\r\n"),
    );
    expect(parseCalendarDocument(document, "UTC")).toMatchObject({ eventCount: 5000, invalidCount: 0 });
  });
  it("fails bounded expansion rather than silently truncating hostile recurrence", () => {
    const doc = parseCalendarDocument(
      calendar(event("UID:dense\r\nDTSTART:20260101T000000Z\r\nRRULE:FREQ=SECONDLY")),
      "UTC",
    );
    expect(() => expandCalendarItem(doc.items[0], [], "2026-11-21", "2026-11-22", "UTC")).toThrow();
  });
  it("uses the latest master revision independently of file ordering", () => {
    const old = event("UID:a\r\nSEQUENCE:1\r\nSUMMARY:Old\r\nDTSTART:20261121T100000Z");
    const latest = event("UID:a\r\nSEQUENCE:2\r\nSUMMARY:New\r\nDTSTART:20261121T120000Z");
    for (const components of [
      [old, latest],
      [latest, old],
    ]) {
      const doc = parseCalendarDocument(calendar(components.join("\r\n")), "UTC");
      expect(calendarItemAnchor(doc.items[0], [], "UTC")?.title).toBe("New");
    }
  });
  it("reconciles a materialized original identity after an override moves years away", () => {
    const doc = parseCalendarDocument(
      calendar(
        [
          event("UID:a\r\nDTSTART:20261121T100000Z\r\nDTEND:20261121T110000Z\r\nRRULE:FREQ=DAILY;COUNT=2"),
          event("UID:a\r\nRECURRENCE-ID:20261121T100000Z\r\nDTSTART:20281121T100000Z\r\nDTEND:20281121T110000Z"),
        ].join("\r\n"),
      ),
      "UTC",
    );
    const values = expandCalendarItem(doc.items[0], [], "2026-11-20", "2026-11-23", "UTC", [
      '["a","instant:1795255200"]',
    ]);
    expect(values).toMatchObject([
      { start: "2028-11-21T10:00:00.000Z", sourceInstanceId: '["a","instant:1795255200"]' },
    ]);
    expect(
      expandCalendarItem(doc.items[0], [], "2026-11-20", "2028-11-23", "UTC", ['["a","instant:1795255200"]']),
    ).toMatchObject([{ start: "2028-11-21T10:00:00.000Z" }]);
  });
  it("keeps two floating originals in a DST gap through RDATE, EXDATE, overrides and reconciliation", () => {
    const expand = (extra = "", overrides = "", ids?: string[], zone = "America/New_York") => {
      const doc = parseCalendarDocument(
        calendar(
          event("UID:g\r\nDTSTART:20260308T023000\r\nRDATE:20260308T033000,20260308T023000" + extra) + overrides,
        ),
        "UTC",
        true,
      );
      return expandCalendarItem(doc.items[0], [], "2026-03-08", "2026-03-09", zone, ids);
    };
    const ids = ["02", "03"].map((h) => JSON.stringify(["g", "floating:2026-03-08T" + h + ":30:00"]));
    expect(
      expand()
        .map((e) => e.sourceInstanceId)
        .sort(),
    ).toEqual(ids);
    expect(
      expand("", "", ids, "UTC")
        .map((e) => e.sourceInstanceId)
        .sort(),
    ).toEqual(ids);
    expect(expand("\r\nEXDATE:20260308T023000").map((e) => e.sourceInstanceId)).toEqual(ids.slice(1));
    const overrides =
      "\r\n" +
      event("UID:g\r\nRECURRENCE-ID:20260308T023000\r\nSTATUS:CANCELLED") +
      "\r\n" +
      event("UID:g\r\nRECURRENCE-ID:20260308T033000\r\nDTSTART:20260308T100000");
    expect(expand("", overrides, ids)).toMatchObject([{ sourceInstanceId: ids[1], start: "2026-03-08T14:00:00.000Z" }]);
    expect(expand("", overrides, [ids[0]])).toEqual([]);
  });
  it("keeps floating recurrence identity stable across reader timezones", () => {
    const doc = parseCalendarDocument(
      calendar(event("UID:floating\r\nDTSTART:20261121T100000\r\nDURATION:PT1H\r\nRRULE:FREQ=DAILY;COUNT=2")),
      "UTC",
    );
    const utc = expandCalendarItem(doc.items[0], [], "2026-11-21", "2026-11-22", "UTC");
    const moscow = expandCalendarItem(doc.items[0], [], "2026-11-21", "2026-11-22", "Europe/Moscow");
    expect(utc[0].sourceInstanceId).toBe('["floating","floating:2026-11-21T10:00:00"]');
    expect(moscow[0].sourceInstanceId).toBe(utc[0].sourceInstanceId);
  });
  it.each([
    "RRULE:FREQ=INVALID",
    "RRULE:FREQ=DAILY;INTERVAL=0",
    "RRULE:FREQ=DAILY;INTER\r\n VAL=0",
    "RDATE;VALUE=PERIOD:20261122T100000Z/20261122T090000Z",
  ])("rejects invalid recurrence data before publishing: %s", (rule) => {
    expect(() =>
      parseCalendarDocument(calendar(event(`UID:invalid-rule\r\nDTSTART:20261121T100000Z\r\n${rule}`)), "UTC", true),
    ).toThrow();
  });
  it("keeps DATE recurrence on a skipped civil day without inventing timed instants", () => {
    const doc = parseCalendarDocument(
      calendar(
        event("UID:skip\r\nDTSTART;VALUE=DATE:20111229\r\nDTEND;VALUE=DATE:20111230\r\nRRULE:FREQ=DAILY;COUNT=3"),
      ),
      "UTC",
    );
    expect(expandCalendarItem(doc.items[0], [], "2011-12-30", "2011-12-31", "Pacific/Apia")).toMatchObject([
      { start: "2011-12-30", end: "2011-12-31", allDay: true },
    ]);
  });
});

it("publishes a singleton even on the previous reader day", () => {
  const doc = parseCalendarDocument(
    calendar(event("UID:tokyo\r\nDTSTART;TZID=Asia/Tokyo:20261010T010000\r\nDURATION:PT1H")),
    "UTC",
  );
  expect(calendarItemAnchor(doc.items[0], [], "UTC")?.start).toBe("2026-10-09T16:00:00.000Z");
});
it("checks raw PERIOD values before hydration", () => {
  expect(() =>
    parseCalendarDocument(
      calendar(event("UID:bad\r\nDTSTART:20260901T080000\r\nRDATE;VALUE=PERIOD:20260931T080000/20260931T090000")),
      "UTC",
    ),
  ).toThrow();
});
it("binds a private VTIMEZONE and preserves same-day PERIOD durations", () => {
  const custom =
    "BEGIN:VTIMEZONE\r\nTZID:Custom/Local\r\nBEGIN:STANDARD\r\nDTSTART:19700101T000000\r\nTZOFFSETFROM:+0330\r\nTZOFFSETTO:+0330\r\nEND:STANDARD\r\nEND:VTIMEZONE\r\n";
  const doc = parseCalendarDocument(
    calendar(
      event(
        "UID:custom\r\nDTSTART;TZID=Custom/Local:20261201T090000\r\nDURATION:PT1H\r\nRDATE;VALUE=PERIOD;TZID=Custom/Local:20261201T140000/PT2H",
      ),
      custom,
    ),
    "UTC",
  );
  const rows = expandCalendarItem(doc.items[0], doc.timezones, "2026-12-01", "2026-12-02", "UTC");
  expect(rows.map((e) => [e.start, e.end])).toEqual([
    ["2026-12-01T05:30:00.000Z", "2026-12-01T06:30:00.000Z"],
    ["2026-12-01T10:30:00.000Z", "2026-12-01T12:30:00.000Z"],
  ]);
  expect(new Set(rows.map((e) => e.sourceInstanceId)).size).toBe(2);
});

it("retains monthly BYDAY/BYSETPOS and inclusive UNTIL beyond two years", () => {
  const doc = parseCalendarDocument(
    calendar(
      event(
        "UID:last\r\nDTSTART:20260130T090000Z\r\nDURATION:PT1H\r\nRRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1;UNTIL=20300131T090000Z",
      ),
    ),
    "UTC",
  );
  expect(doc.items[0].ical).toContain("BYSETPOS=-1");
  const rows = expandCalendarItem(doc.items[0], [], "2030-01-01", "2030-03-01", "UTC");
  expect(rows.map((r) => r.start)).toEqual(["2030-01-31T09:00:00.000Z"]);
});
it("prefers DTSTAMP at equal SEQUENCE and respects cancellation of the whole UID", () => {
  const a = event("UID:x\r\nSEQUENCE:2\r\nDTSTAMP:20251210T000000Z\r\nDTSTART:20260101T100000Z\r\nRRULE:FREQ=DAILY");
  const b = event("UID:x\r\nSEQUENCE:2\r\nDTSTAMP:20251211T000000Z\r\nSTATUS:CANCELLED");
  const doc = parseCalendarDocument(calendar([b, a].join("\r\n")), "UTC");
  expect(doc.items[0].cancelled).toBe(true);
  expect(expandCalendarItem(doc.items[0], [], "2026-01-01", "2026-01-02", "UTC")).toEqual([]);
});

it("never authorizes subscription deletion from an iTIP message", () => {
  const data = event("UID:a\r\nDTSTART:20261121T100000Z");
  for (const method of ["REQUEST", "CANCEL", "REPLY", "ADD", "COUNTER", "REFRESH", "DECLINECOUNTER"]) {
    const message = calendar(data, "METHOD:" + method + "\r\n");
    expect(parseCalendarDocument(message, "UTC").items).toHaveLength(1);
    expect(() => parseCalendarDocument(message, "UTC", true)).toThrow();
  }
  expect(parseCalendarDocument(calendar(""), "UTC", true).items).toHaveLength(0);
  expect(parseCalendarDocument(calendar(data, "METHOD:PUBLISH\r\n"), "UTC", true).items).toHaveLength(1);
});

describe("CalDAV calendar-timezone metadata", () => {
  it("extracts only time zone rules and never changes floating event interpretation", async () => {
    const { calendarTimezone } = await import("./engine");
    const zone = [
      "BEGIN:VTIMEZONE",
      "TZID:Europe/Berlin",
      "TZURL:https://private.test/zone",
      "BEGIN:STANDARD",
      "DTSTART:19700101T000000",
      "TZOFFSETFROM:+0100",
      "TZOFFSETTO:+0100",
      "END:STANDARD",
      "END:VTIMEZONE",
    ].join("\r\n");
    for (const body of [zone, calendar(zone)]) {
      const value = JSON.parse(calendarTimezone(body));
      expect(value.tzid).toBe("Europe/Berlin");
      expect(value.definition).toContain("TZOFFSETTO:+0100");
      expect(value.definition).not.toContain("private.test");
    }
    expect(JSON.parse(calendarTimezone("Asia/Tokyo"))).toEqual({ tzid: "Asia/Tokyo" });
    for (const bad of [
      "",
      "Not/AZone",
      zone.replace("19700101", "20269945"),
      zone.replace("END:STANDARD", ""),
      zone.replace("TZOFFSETTO:+0100", ""),
    ]) {
      expect(() => calendarTimezone(bad)).toThrow();
    }
    const doc = parseCalendarDocument(calendar(event("UID:a\r\nDTSTART:20261121T100000")), "UTC", true);
    expect(expandCalendarItem(doc.items[0], [], "2026-11-21", "2026-11-22", "UTC")[0].sourceTime?.basis).toBe(
      "FLOATING",
    );
  });
});
