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

export type CalendarProviderKindDTO = "YANDEX" | "CALDAV";
export type CalendarSyncStatus = { problem: string | null; lastSuccess: number | null; fresh: boolean };
export type CalendarIntegrationDTO = {
  provider: CalendarProviderKindDTO;
  revision: string;
  account: string;
  serverUrl: string | null;
  error: string | null;
  needsReconnect: boolean;
  calendars: (CalendarSyncStatus & { id: string; name: string; primary?: boolean; available: boolean })[];
  selectedCalendarIds: string[];
};
export type CalendarSettingsDTO = { integrations: CalendarIntegrationDTO[] };
export type CalendarAccountRequest =
  | { kind: "settings" }
  | {
      kind: "connect";
      provider: CalendarProviderKindDTO;
      login: string;
      password: string;
      server?: string;
      revision?: string;
    }
  | { kind: "select"; provider: CalendarProviderKindDTO; revision: string; calendar: string; selected: boolean }
  | { kind: "disconnect"; provider: CalendarProviderKindDTO; revision: string };
