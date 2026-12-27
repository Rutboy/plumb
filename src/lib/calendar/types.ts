export type CalendarDTO = { id: string; name: string; primary: boolean };
// All-day endpoints are date-only (end exclusive); timed endpoints are instants.
export type CalendarEventDTO = {
  details?: import("./event-details").EventDetails;
  sourceTime?: {
    basis: "DATE" | "INSTANT" | "ZONED" | "FLOATING";
    endBasis?: "DATE" | "INSTANT" | "ZONED" | "FLOATING";
    start: string;
    end: string;
    original?: string;
    originalDate?: string;
    originalBasis?: "DATE" | "INSTANT" | "ZONED" | "FLOATING";
    tzid?: string;
    timezones?: string[];
  };
  /** Missing on old cached DTOs: UNKNOWN, never public by inference. */
  sensitivity?: "UNKNOWN" | "DEFAULT" | "PUBLIC" | "PRIVATE" | "CONFIDENTIAL";
  providerEventId?: string;
  id: string;
  /** Stable original recurrence slot, independent of transport response IDs. */
  sourceInstanceId?: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  calendarId: string;
  calendarName: string;
  htmlLink?: string;
};
