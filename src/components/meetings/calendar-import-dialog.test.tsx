// KakDela R2 file scenarios with native receipts instead of HTTP polling.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguage } from "@/i18n";
import type { CalendarJob, CalendarRequest } from "@/model";
import { CalendarImportDialog } from "./calendar-import-dialog";

const host = vi.hoisted(() => ({
  drop: vi.fn(),
  request: vi.fn(),
  read: vi.fn(),
  reload: vi.fn(),
  close: vi.fn(),
  check: vi.fn(),
}));
vi.mock("@/platform", () => ({
  uuid: () => "request",
  local: {
    readCalendar: host.read,
    calendarJob: host.request,
    checkCalendar: host.check,
    onDrop: host.drop,
  },
}));
vi.mock("@/components/journal/shared/journal-controller", () => ({
  useJournalController: () => ({
    activeSpace: { id: "work" },
    spaces: [
      { id: "work", name: "Работа" },
      { id: "home", name: "Личное", isSystem: true },
    ],
    data: { calendars: [{ id: "old", name: "Архив" }] },
    reload: host.reload,
  }),
}));
vi.mock("./meetings-session", () => ({ useMeetingsSession: () => ({ timeZone: "UTC" }) }));
const ready: CalendarJob = {
  id: "request",
  state: "ready",
  filename: "Team.ics",
  summary: {
    name: "",
    invalidCount: 0,
    eventCount: 8,
    seriesCount: 1,
    warnings: ["UNSUPPORTED_ALARMS"],
    range: { from: "2026-01-01", to: null, unbounded: true },
  },
  destination: null,
  result: null,
};
const done = {
  ...ready,
  state: "completed",
  result: { added: 8, invalidCount: 0, duplicates: 0, conflicts: 0, calendarId: "new" },
};
function open() {
  return render(<CalendarImportDialog onClose={host.close} />);
}
const button = (name: string) => screen.getByRole("button", { name });
beforeEach(() => {
  vi.resetAllMocks();
  host.drop.mockResolvedValue(() => {});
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
  HTMLElement.prototype.hasPointerCapture = () => false;
  host.request.mockResolvedValue(null);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("prepares on selection, retains the draft and checks conflicts before switching back", async () => {
  host.read.mockResolvedValue({ ...ready, state: "parsing" });
  host.request.mockImplementation(async (_: string, command: CalendarRequest) =>
    command.kind === "prepare" ? ready : null,
  );
  host.check.mockResolvedValue({ added: 5, duplicates: 2, conflicts: 1 });
  open();
  fireEvent.click(await screen.findByText("Выбрать файл"));
  expect(await screen.findByText("8 событий")).toBeTruthy();
  expect(host.read).toHaveBeenCalledWith("work", "request", "UTC", undefined);
  expect(host.request).toHaveBeenCalledWith("work", { kind: "prepare", id: "request" });
  expect(screen.getByDisplayValue("Team")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Название календаря"), { target: { value: "Планы" } });
  fireEvent.keyDown(screen.getByLabelText("Куда импортировать"), { key: "Enter" });
  fireEvent.click(await screen.findByRole("option", { name: "Архив" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Дубликатов: 2. Конфликтов: 1.");
  expect(host.check).toHaveBeenCalledWith("work", "request", "old");
  fireEvent.keyDown(screen.getByLabelText("Куда импортировать"), { key: "Enter" });
  fireEvent.click(await screen.findByRole("option", { name: "Новый календарь" }));
  expect(screen.getByDisplayValue("Планы")).toBeTruthy();
  expect(host.read).toHaveBeenCalledTimes(1);
});
it("recovers a lost confirmation without issuing a second calendar", async () => {
  host.request
    .mockResolvedValueOnce(ready)
    .mockRejectedValueOnce(Error())
    .mockResolvedValueOnce(done)
    .mockResolvedValue(done);
  open();
  fireEvent.click(await screen.findByText("Импортировать события"));
  await waitFor(() => expect(host.close).toHaveBeenCalledTimes(1));
  expect(host.request.mock.calls.map((c) => c[1].kind)).toEqual(["status", "confirm", "status", "dismiss"]);
  expect(host.request.mock.calls[1][1].destination).toEqual({
    kind: "new",
    name: "Team",
    color: "blue",
    spaceIds: ["home"],
  });
  expect(host.reload).toHaveBeenCalledTimes(1);
});
it("finishes a queued operation after close and refreshes the library", async () => {
  let finish!: (value: unknown) => void;
  host.request.mockResolvedValueOnce({ ...ready, state: "queued" }).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const view = open();
  await screen.findByText("Импортируем события");
  fireEvent.click(screen.getByText("Закрыть", { selector: "button" }));
  view.unmount();
  finish(done);
  await waitFor(() => expect(host.reload).toHaveBeenCalledTimes(1));
  expect(host.request.mock.calls.map((c) => c[1].kind)).toEqual(["status", "publish", "dismiss"]);
});
it("reports committed partial results even when cancel races publication", async () => {
  const result = { ...done, result: { ...done.result, conflicts: 2, added: 6 } };
  host.request.mockResolvedValueOnce(ready).mockResolvedValueOnce(result);
  open();
  await screen.findByText("Импортировать события");
  fireEvent.click(button("Отменить"));
  expect((await screen.findByRole("alert")).textContent).toContain("Конфликтов: 2");
  expect(host.close).not.toHaveBeenCalled();
});
it("rejects empty or unsupported drops without starting an operation", async () => {
  open();
  const drop = await screen.findByLabelText("Область загрузки календаря");
  for (const [name, error] of [
    ["bad.txt", "Выберите файл .ics."],
    ["empty.ics", "Файл пуст."],
  ]) {
    fireEvent.drop(drop, { dataTransfer: { files: [new File([], name)] } });
    expect(screen.getByRole("alert").textContent).toBe(error);
  }
  expect(host.request).toHaveBeenCalledTimes(1);
});

it("retains a failed link, previews an empty subscription and reuses the destination receipt", async () => {
  host.request.mockImplementation(async (_: string, command: CalendarRequest) => {
    if (command.kind === "subscribe")
      return command.url === "bad"
        ? { ...ready, state: "failed", subscription: true, problem: "invalid" }
        : { ...ready, subscription: true, state: "parsing" };
    if (command.kind === "prepare")
      return { ...ready, subscription: true, summary: { ...ready.summary, eventCount: 0, seriesCount: 0 } };
    if (command.kind === "confirm")
      return { ...ready, subscription: true, state: "queued", destination: command.destination };
    if (command.kind === "publish") return { ...done, subscription: true };
    return null;
  });
  render(<CalendarImportDialog subscription onClose={host.close} />);
  const field = await screen.findByLabelText("Ссылка на календарь");
  fireEvent.change(field, { target: { value: "bad" } });
  fireEvent.click(button("Продолжить"));
  expect((await screen.findByRole("alert")).textContent).toContain("HTTPS");
  fireEvent.change(screen.getByDisplayValue("bad"), { target: { value: "webcal://calendar.example.test" } });
  fireEvent.click(button("Продолжить"));
  expect(await screen.findByText("В календаре пока нет событий")).toBeTruthy();
  expect(screen.queryByLabelText("Куда импортировать")).toBeNull();
  fireEvent.click(button("Подключить календарь"));
  await waitFor(() => expect(host.reload).toHaveBeenCalledOnce());
  expect(host.request.mock.calls.at(-1)?.[1]).toEqual({ kind: "dismiss", id: "request" });
});
it("restores replacement with a mandatory warning and no editable destination", async () => {
  host.request.mockResolvedValueOnce({ ...ready, subscription: true, target: "old" });
  render(<CalendarImportDialog subscription target="old" onClose={host.close} />);
  expect(await screen.findByText("Связанные заметки сохранятся.")).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toContain("обновит события");
  expect(screen.queryByLabelText("Название календаря")).toBeNull();
});

it.each([undefined, "old"])("does not register native file drops in URL forms (%s)", async (target) => {
  render(<CalendarImportDialog subscription target={target} onClose={host.close} />);
  await waitFor(() => expect(document.activeElement?.id).toBe("calendar-subscription-url"));
  expect(host.drop).not.toHaveBeenCalled();
});
