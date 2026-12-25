import { act, renderHook, cleanup } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { MeetingsSessionProvider, useMeetingsSession } from "@/components/meetings/meetings-session";
import { eventsOnDay } from "@/calendar-data";
import { parseDateKey } from "@/lib/date";
import type { EventRecord } from "@/model";
const fixture = vi.hoisted(() => ({ replace: vi.fn(), events: [] as EventRecord[] }));
vi.mock("@/components/journal/shared/journal-controller", () => ({
  useJournalController: () => ({
    account: { accountId: "test" },
    activeSpace: { id: "local" },
    viewPath: "/spaces/local/meetings/2026-12-01?meeting=a",
    view: { kind: "meetings", date: "2026-12-01" },
    data: { calendars: [{ id: "cal", name: "Local" }], events: fixture.events },
  }),
}));
vi.mock("@/components/navigation/journal-navigation-state", () => ({ useJournalNavigation: () => ({}) }));
vi.mock("@/navigation", () => ({ useRouter: () => ({ replace: fixture.replace }) }));
it("keeps navigation and the agenda in the selected calendar period", () => {
  const event = (id: string, title: string, start: string, end: string): EventRecord => ({
    id,
    title,
    start,
    end,
    calendarId: "cal",
    allDay: true,
    description: "",
    location: "",
    noteId: null,
    importKey: null,
  });

  fixture.events = [
    event("a", "Tuesday meeting", "2026-12-01", "2026-12-02"),
    event("b", "Next week", "2026-12-08", "2026-12-09"),
    {
      ...event("c", "Timed meeting", new Date(2026, 11, 1, 9).toISOString(), new Date(2026, 11, 1, 10).toISOString()),
      allDay: false,
    },
  ];
  const { result } = renderHook(useMeetingsSession, { wrapper: MeetingsSessionProvider });
  try {
    expect(result.current.selectedId).toBe("a");
    for (const mode of ["dayGridMonth", "timeGridWeek", "timeGridDay", "listWeek"] as const) {
      act(() => result.current.setView(mode));
      expect(result.current.view).toBe(mode);
    }
    const titles = (day: string) => eventsOnDay(result.current.events, parseDateKey(day)).map((e) => e.title);
    expect(titles("2026-12-01")).toEqual(["Tuesday meeting", "Timed meeting"]);
    act(() => result.current.setDate(parseDateKey("2026-12-08")));
    expect(fixture.replace).toHaveBeenCalledWith("/spaces/local/meetings/2026-12-08");
    expect(titles("2026-12-08")).toEqual(["Next week"]);
    expect(titles("2026-12-09")).toEqual([]);
    act(() => result.current.toggle("cal", false));
    expect(result.current.hidden).toEqual(["cal"]);
  } finally {
    cleanup();
    localStorage.clear();
  }
});
