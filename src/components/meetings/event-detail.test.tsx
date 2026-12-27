// KakDela components/meetings/event-detail.test.tsx adapted to the local commit/read boundary.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguage } from "@/i18n";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { Snapshot } from "@/model";
import { EventDetail } from "./event-detail";

const fixture = vi.hoisted(() => ({ mutate: vi.fn(), reload: vi.fn(), push: vi.fn(), data: {} as Snapshot }));
vi.mock("@/components/journal/shared/journal-controller", () => ({
  useJournalController: () => ({
    activeSpace: { id: "local" },
    spaces: [{ id: "local", name: "Дом" }],
    router: { push: fixture.push },
    data: fixture.data,
    canLeave: async () => true,
    mutate: fixture.mutate,
    reload: fixture.reload,
  }),
}));
vi.mock("./meetings-session", () => ({
  useMeetingsSession: () => ({
    events: fixture.data.events,
    view: "timeGridWeek",
    date: "2026-03-29",
    timeZone: "UTC",
    calendars: [{ id: "work", title: "Встречи", color: "blue", spaceIds: ["local"] }],
  }),
}));

beforeEach(() => {
  vi.resetAllMocks();
  setLanguage("ru");
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
  HTMLElement.prototype.scrollIntoView = vi.fn();
  fixture.data = {
    calendars: [],
    folders: [],
    notes: [],
    references: [],
    events: [
      {
        id: "meeting",
        calendarId: "work",
        title: "План",
        start: "2026-03-29T00:30:00Z",
        end: "2026-03-29T01:15:00Z",
        timeZone: "Europe/Berlin",
        allDay: false,
        location: "",
        description: "",
        noteId: null,
        importKey: null,
      },
    ],
  };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setLanguage("en");
});
const open = () =>
  render(<EventDetail id="meeting" onClose={vi.fn()} anchor={null} returnFocus={vi.fn()} />, {
    wrapper: TooltipProvider,
  });
const button = (name: string) => screen.getByRole("button", { name });
it("shows the authored zone in the card across DST even when the grid uses UTC", () => {
  open();
  expect(screen.getByText("29 марта, 01:30–03:15")).toBeVisible();
  expect(screen.getByText("45 минут · UTC+1 → UTC+2")).toBeVisible();
});
it("reuses the document identity after an unconfirmed quick-note operation", async () => {
  fixture.mutate.mockRejectedValueOnce(Error("ipc")).mockResolvedValueOnce(undefined);
  open();
  fireEvent.click(button("Создать заметку с аудио"));
  await screen.findByRole("alert");
  expect(fixture.push).not.toHaveBeenCalled();
  fireEvent.click(button("Повторить сохранение"));
  await waitFor(() => expect(fixture.push).toHaveBeenCalledOnce());
  const first = fixture.mutate.mock.calls[0][0];
  expect(first).toMatchObject({
    kind: "linkMeetingNote",
    id: "meeting",
    audio: true,
    title: "План — 29.03.2026 01:30",
  });
  expect(fixture.mutate.mock.calls[1][0]).toEqual(first);
  expect(fixture.push.mock.calls[0][0]).toContain(first.noteId);
});
it("retries the snapshot after committed attachment without writing again", async () => {
  fixture.data.notes = [
    {
      id: "note",
      title: "Решения",
      folderId: null,
      area: "notes",
      day: null,
      deletedAt: null,
      markdown: "",
      updatedAt: "",
      revision: 0,
    },
  ];
  fixture.mutate.mockImplementationOnce(async (_change, committed) => {
    committed();
    throw Error("snapshot");
  });
  fixture.reload.mockImplementationOnce(async () => {
    fixture.data.meetingNotes = [{ eventId: "meeting", noteId: "note" }];
  });
  open();
  fireEvent.click(button("Привязать заметку"));
  fireEvent.click(await screen.findByRole("option", { name: "Решения" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Изменения сохранены");
  fireEvent.click(button("Повторить"));
  await waitFor(() => expect(button("Добавить материалы")).toHaveFocus());
  expect(fixture.mutate).toHaveBeenCalledOnce();
  expect(fixture.reload).toHaveBeenCalledOnce();
  expect(fixture.push).not.toHaveBeenCalled();
  expect(button("Решения")).toBeVisible();
});
