import type ICAL from "ical.js";
import { calDAVObject } from "./write-ical";

const utcStamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const sentFields = ["uid", "summary", "dtstart", "dtend", "dtstamp", "last-modified", "sequence"];
const serverFields = [...sentFields, "created", "transp", "class", "organizer", "categories", "url"];
const eventUrl = /^https:\/\/calendar\.yandex\.ru\/event\?event_id=[0-9]{1,30}$/;
const utcZoneUrl = "http://tzurl.org/zoneinfo/Etc/UTC";

function properties(component: ICAL.Component, allowed: string[]) {
  const found = new Map<string, unknown>();
  for (const property of component.getAllProperties()) {
    const [name, params, type, ...values] = property.toJSON();
    if (
      !allowed.includes(name) ||
      found.has(name) ||
      values.length !== 1 ||
      Object.entries(params).some(
        ([key, value]) => name !== "organizer" || key !== "cn" || typeof value !== "string",
      ) ||
      (["dtstart", "dtend", "dtstamp", "last-modified", "created"].includes(name) && type !== "date-time")
    )
      throw Error();
    found.set(name, values[0]);
  }
  return found;
}

function validateUtcZone(zone: ICAL.Component) {
  const outer = properties(zone, ["tzid", "tzurl", "x-lic-location"]);
  const tzid = outer.get("tzid");
  if (
    tzid !== "Etc/UTC" ||
    (outer.has("x-lic-location") && outer.get("x-lic-location") !== tzid) ||
    (outer.has("tzurl") && outer.get("tzurl") !== utcZoneUrl)
  )
    throw Error();
  const [standard, ...other] = zone.getAllSubcomponents();
  if (!standard || standard.name !== "standard" || other.length || standard.getAllSubcomponents().length) throw Error();
  const values = properties(standard, ["tzoffsetfrom", "tzoffsetto", "tzname", "dtstart", "rdate"]);
  if (
    values.get("tzoffsetfrom") !== "+00:00" ||
    values.get("tzoffsetto") !== "+00:00" ||
    values.get("tzname") !== "UTC" ||
    values.get("dtstart") !== "1601-01-01T00:00:00" ||
    (values.has("rdate") && values.get("rdate") !== values.get("dtstart"))
  )
    throw Error();
}

/** Compare only the simple, timed UTC event accepted by the acknowledged-create path. */
export function verifyYandexCreate(sent: string, received: string, uid: string, proof: string, login: string) {
  const original = calDAVObject(sent, uid);
  const remote = calDAVObject(received, uid);
  const before = properties(original.root, ["version", "prodid", "x-plumb-operation"]);
  const after = properties(remote.root, ["version", "prodid", "calscale"]);
  if (
    !proof ||
    before.get("x-plumb-operation") !== proof ||
    before.get("version") !== "2.0" ||
    after.get("version") !== "2.0" ||
    after.get("calscale") !== "GREGORIAN" ||
    typeof after.get("prodid") !== "string" ||
    original.root.getAllSubcomponents().length !== 1 ||
    original.master.getAllSubcomponents().length ||
    remote.master.getAllSubcomponents().length
  )
    throw Error();
  const other = remote.root.getAllSubcomponents().filter((part) => part !== remote.master);
  if (other.length > 1 || other.some((part) => part.name !== "vtimezone")) throw Error();
  for (const zone of other) validateUtcZone(zone);

  const expected = properties(original.master, sentFields);
  const actual = properties(remote.master, serverFields);
  const categories = actual.get("categories");
  if (
    typeof expected.get("summary") !== "string" ||
    expected.get("summary") !== actual.get("summary") ||
    expected.get("sequence") !== 0 ||
    actual.get("sequence") !== 0 ||
    actual.get("transp") !== "OPAQUE" ||
    actual.get("class") !== "PRIVATE" ||
    !login.includes("@") ||
    String(actual.get("organizer")).toLowerCase() !== `mailto:${login.toLowerCase()}` ||
    (categories !== undefined &&
      (typeof categories !== "string" || categories.length > 255 || /[\r\n]/.test(categories))) ||
    (actual.has("url") && !eventUrl.test(String(actual.get("url"))))
  )
    throw Error();
  for (const key of ["dtstart", "dtend"]) {
    const stamp = expected.get(key);
    if (typeof stamp !== "string" || !utcStamp.test(stamp) || stamp !== actual.get(key)) throw Error();
  }
  for (const key of ["created", "dtstamp", "last-modified"]) {
    const stamp = actual.get(key);
    if (typeof stamp !== "string" || !utcStamp.test(stamp)) throw Error();
  }
}
