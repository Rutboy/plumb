import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { Calendar } from "../src/calendar";
import type { EventRecord } from "../src/model";

it("keeps navigation and the agenda in the selected calendar period", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 1, 12));
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const calendar = { id: "cal", name: "Local" };
  const event = (id: string, title: string, start: string, end: string): EventRecord => ({
    id,
    title,
    start,
    end,
    calendarId: calendar.id,
    allDay: true,
    description: "",
    location: "",
    noteId: null,
    importKey: null,
  });
  try {
    await act(() =>
      root.render(
        <Calendar
          language="en"
          data={{
            calendars: [calendar],
            events: [
              event("a", "Tuesday meeting", "2026-12-01", "2026-12-02"),
              event("b", "Next week", "2026-12-08", "2026-12-09"),
              {
                ...event(
                  "c",
                  "Timed meeting",
                  new Date(2026, 11, 1, 9).toISOString(),
                  new Date(2026, 11, 1, 10).toISOString(),
                ),
                allDay: false,
              },
            ],
            notes: [],
            folders: [],
            references: [],
            boards: [],
            tasks: [],
          }}
          mutate={vi.fn()}
          nameForm={vi.fn()}
          openNote={vi.fn()}
          notify={vi.fn()}
          report={vi.fn()}
        />,
      ),
    );
    const view = container.querySelector<HTMLSelectElement>('[aria-label="Calendar view"]')!;
    const next = container.querySelector<HTMLButtonElement>('[aria-label="Next period"]')!;
    const agenda = container.querySelector(".event-agenda")!;
    await act(() => {
      view.value = "Month";
      view.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(container.querySelectorAll(".calendar-cell")).toHaveLength(42);
    expect(agenda).toHaveTextContent("Tuesday meeting");

    await act(() => {
      view.value = "Week";
      view.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(container.querySelectorAll(".calendar-cell")).toHaveLength(7);
    expect(container.querySelector(".meeting-all-day-cell .event-chip")).toHaveTextContent("Tuesday meeting");
    const timed = container.querySelector(".meeting-timed-event");
    expect(timed).toHaveTextContent("Timed meeting");
    expect(timed).toHaveStyle({ top: "576px", height: "64px" });
    await act(() => next.click());
    expect(agenda).toHaveTextContent("Next week");
    expect(agenda).not.toHaveTextContent("Tuesday meeting");

    await act(() => {
      view.value = "Day";
      view.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(container.querySelector(".calendar")).toBeNull();
    expect(agenda).toHaveTextContent("Next week");
    await act(() => next.click());
    expect(agenda).toHaveTextContent("No events scheduled");
  } finally {
    await act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
