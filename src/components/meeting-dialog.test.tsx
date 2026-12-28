import { cleanup, fireEvent, render as renderComponent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MeetingDialog } from "./meeting-dialog";
import { defaultMeetingEnd } from "@/lib/meetings/ui-time";
import { parseDateKey } from "@/lib/date";
import { setLanguage } from "@/i18n";
const reload = vi.hoisted(() => vi.fn());
const submit = vi.hoisted(() => vi.fn());
const data = vi.hoisted(() => ({
  workspace: "workspace",
  calendars: [
    { id: "local", name: "Local" },
    { id: "remote", name: "Team", dav: { revision: "grant" } },
  ],
  events: [],
}));
import { local } from "@/platform";
vi.mock("@/components/journal/shared/journal-controller", () => ({
  useJournalController: () => ({ data, activeSpace: { id: data.workspace }, mutate: submit, reload }),
}));
import { TooltipProvider } from "@/components/ui/tooltip";
const date = parseDateKey("2026-12-31");
const render = (ui: React.ReactElement) => renderComponent(ui, { wrapper: TooltipProvider });
it("keeps a collapsed quick description and exposes only the primary footer action", async () => {
  submit.mockResolvedValue({});
  render(
    <MeetingDialog
      calendarId="local"
      date={date}
      mode="create"
      detailsEnabled
      onClose={vi.fn()}
      presentation={{ anchor: null, returnFocus: vi.fn() }}
    />,
  );
  expect(screen.getByRole("button", { name: "Закрыть" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Отмена" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Добавить место" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Добавить ссылку на звонок" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Добавить участников" })).toBeNull();
  fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Повестка" } });
  fireEvent.click(screen.getByRole("button", { name: "Добавить описание" }));
  const description = screen.getByLabelText("Описание встречи");
  expect(description).toHaveFocus();
  fireEvent.change(description, { target: { value: "Первая строка\nВторая строка" } });
  fireEvent.click(screen.getByRole("button", { name: "Свернуть описание" }));
  expect(screen.queryByLabelText("Описание встречи")).toBeNull();
  expect(screen.getByRole("button", { name: "Показать описание" })).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Создать встречу" }));
  await waitFor(() => expect(submit).toHaveBeenCalledOnce());
  expect(submit.mock.calls[0][0].event.details).toEqual({ description: "Первая строка\nВторая строка" });
});
it("submits all-day civil dates with an exclusive end and retains the draft on failure", async () => {
  submit.mockRejectedValueOnce(new Error("Не сохранено")).mockResolvedValue({});
  render(<MeetingDialog calendarId="local" date={date} mode="create" allDayEnabled initialAllDay onClose={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Выходной" } });
  fireEvent.click(screen.getByRole("button", { name: "Создать встречу" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Не удалось сохранить встречу");
  expect(submit.mock.calls[0][0].event).toMatchObject({ start: "2026-12-31", end: "2027-01-01", allDay: true });
  expect(screen.getByRole("checkbox", { name: "Весь день" })).toBeChecked();
  fireEvent.click(screen.getByRole("button", { name: "Создать встречу" }));
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
  expect(submit.mock.calls[0][0]).toEqual(submit.mock.calls[1][0]);
});
beforeEach(() => {
  setLanguage("ru");
  data.workspace = "workspace";
  submit.mockReset();
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 31, 8, 45));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
});
afterEach(() => {
  setLanguage("en");
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
});
it.each([
  [18, 52, 0, 0, "19:00", "19:30", "31.12.2026", "31.12.2026"],
  [18, 42, 0, 0, "19:00", "19:30", "31.12.2026", "31.12.2026"],
  [19, 1, 0, 0, "19:30", "20:00", "31.12.2026", "31.12.2026"],
  [19, 0, 0, 0, "19:00", "19:30", "31.12.2026", "31.12.2026"],
  [19, 0, 0, 1, "19:30", "20:00", "31.12.2026", "31.12.2026"],
  [19, 30, 0, 0, "19:30", "20:00", "31.12.2026", "31.12.2026"],
  [19, 30, 1, 0, "20:00", "20:30", "31.12.2026", "31.12.2026"],
  [23, 29, 0, 0, "23:30", "00:00", "31.12.2026", "01.01.2027"],
  [23, 45, 0, 0, "00:00", "00:30", "01.01.2027", "01.01.2027"],
  [0, 0, 0, 0, "00:00", "00:30", "31.12.2026", "31.12.2026"],
] as const)(
  "rounds local %i:%i:%i.%i up to a half-hour slot",
  (hour, minute, second, millisecond, start, end, startDate, endDate) => {
    vi.setSystemTime(new Date(2026, 11, 31, hour, minute, second, millisecond));
    render(<MeetingDialog calendarId="local" date={date} mode="create" onClose={vi.fn()} />);
    expect(screen.getByLabelText("Начало", { exact: true })).toHaveValue(start);
    expect(screen.getByLabelText("Завершение", { exact: true })).toHaveValue(end);
    expect(screen.getByLabelText("Дата", { exact: true })).toHaveTextContent(startDate);
    expect(screen.getByLabelText("Дата завершения", { exact: true })).toHaveTextContent(endDate);
  },
);
it("keeps the selected journal date and captures the default only when the form opens", () => {
  vi.setSystemTime(new Date(2026, 9, 28, 18, 42));
  const view = render(<MeetingDialog calendarId="local" date={date} mode="create" onClose={vi.fn()} />);
  expect(screen.getByLabelText("Дата", { exact: true })).toHaveTextContent("31.12.2026");
  expect(screen.getByLabelText("Начало", { exact: true })).toHaveValue("19:00");
  vi.setSystemTime(new Date(2026, 9, 29, 0, 1));
  fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Планирование" } });
  expect(screen.getByLabelText("Начало", { exact: true })).toHaveValue("19:00");
  expect(screen.getByLabelText("Дата", { exact: true })).toHaveTextContent("31.12.2026");
  view.unmount();
  render(<MeetingDialog calendarId="local" date={date} mode="create" onClose={vi.fn()} />);
  expect(screen.getByLabelText("Начало", { exact: true })).toHaveValue("00:30");
});
it("defaults to thirty minutes, including the next civil day", () => {
  expect(defaultMeetingEnd(date, "23:45", "UTC")).toEqual({ date: "2027-01-01", time: "00:15" });
  render(<MeetingDialog calendarId="local" date={date} mode="create" onClose={vi.fn()} />);
  expect(screen.getByLabelText("Завершение")).toHaveValue("09:30");
  fireEvent.change(screen.getByLabelText("Начало"), { target: { value: "10:30" } });
  expect(screen.getByLabelText("Завершение")).toHaveValue("11:00");
});
it.each(["create", "move"] as const)(
  "updates the end after every valid start change in %s, even after a manual end",
  async (mode) => {
    const meeting = {
      location: "",
      description: "",
      importKey: null,
      id: crypto.randomUUID(),
      title: "Планирование",
      start: "2026-12-31T09:00:00Z",
      end: "2026-12-31T11:00:00Z",
      timeZone: "UTC",
      origin: "NATIVE",
      allDay: false,
      calendarId: "",
      calendarName: "",
      seriesId: null,
      recurrence: null,
      noteId: null,
      stale: false,
    };
    render(
      <MeetingDialog
        calendarId="local"
        date={date}
        mode={mode}
        meeting={mode === "move" ? meeting : undefined}
        onClose={vi.fn()}
      />,
    );
    // Opening an existing meeting preserves its current duration until start changes.
    expect(screen.getByLabelText("Завершение", { exact: true })).toHaveValue(mode === "move" ? "11:00" : "09:30");
    fireEvent.click(screen.getByRole("button", { name: "Начало: выбрать время" }));
    const minutes = await screen.findByRole("radiogroup", { name: "Минуты" });
    fireEvent.click(within(minutes).getByRole("radio", { name: "00" }));
    expect(screen.getByLabelText("Завершение", { exact: true })).toHaveValue(mode === "move" ? "11:00" : "09:30");
    fireEvent.change(screen.getByLabelText("Завершение", { exact: true }), { target: { value: "15:00" } });
    expect(screen.getByLabelText("Завершение", { exact: true })).toHaveValue("15:00");
    fireEvent.change(screen.getByLabelText("Начало", { exact: true }), { target: { value: "18:00" } });
    expect(screen.getByLabelText("Завершение", { exact: true })).toHaveValue("18:30");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Начало", { exact: true }), { target: { value: "18:" } });
    expect(screen.getByLabelText("Завершение", { exact: true })).toHaveValue("18:30");
    fireEvent.change(screen.getByLabelText("Начало", { exact: true }), { target: { value: "23:45" } });
    expect(screen.getByLabelText("Завершение", { exact: true })).toHaveValue("00:15");
    expect(screen.getByLabelText("Дата завершения", { exact: true })).toHaveTextContent("01.01.2027");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  },
);
it("rejects incomplete and out-of-range typed times without corrupting the default end", () => {
  render(<MeetingDialog calendarId="local" date={date} mode="create" onClose={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Планирование" } });
  for (const value of ["1", "25:00", "12:60", "ab:cd"]) {
    fireEvent.change(screen.getByLabelText("Начало", { exact: true }), { target: { value } });
    expect(screen.getByRole("button", { name: "Создать встречу" })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("ЧЧ:ММ");
    expect(screen.getByLabelText("Завершение", { exact: true })).toHaveValue("09:30");
  }
  fireEvent.change(screen.getByLabelText("Начало", { exact: true }), { target: { value: "23:45" } });
  expect(screen.getByLabelText("Завершение", { exact: true })).toHaveValue("00:15");
  expect(screen.getByLabelText("Дата завершения", { exact: true })).toHaveTextContent("01.01.2027");
  expect(screen.getByRole("button", { name: "Создать встречу" })).toBeEnabled();
});

it("closes a required date picker after choosing its selected day and opens the current end month", async () => {
  render(<MeetingDialog calendarId="local" date={date} mode="create" onClose={vi.fn()} />);
  fireEvent.click(screen.getByLabelText("Дата", { exact: true }));
  const calendar = await screen.findByRole("grid");
  fireEvent.click(within(calendar).getByRole("button", { name: /31 декабря 2026/ }));
  expect(screen.getByLabelText("Дата", { exact: true })).toHaveAttribute("aria-expanded", "false");
  fireEvent.change(screen.getByLabelText("Начало", { exact: true }), { target: { value: "23:45" } });
  fireEvent.click(screen.getByLabelText("Дата завершения", { exact: true }));
  expect(await screen.findByText(/январь 2027/i)).toBeVisible();
});

const meeting = {
  id: "local-event",
  calendarId: "local",
  title: "Годовщина",
  description: "",
  location: "",
  allDay: false,
  start: "2026-10-25T01:10:27Z",
  end: "2026-10-25T01:45:27Z",
  timeZone: "Europe/Berlin",
  noteId: null,
  importKey: null,
};

it("preserves the second occurrence of a repeated hour when editing the title", async () => {
  render(<MeetingDialog calendarId="local" date={date} meeting={meeting} mode="move" onClose={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("Название"), { target: { value: "План" } });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  await waitFor(() =>
    expect(submit.mock.calls[0][0]).toMatchObject({
      kind: "event",
      event: expect.objectContaining({ title: "План", start: meeting.start, end: meeting.end }),
    }),
  );
});

it("preserves a custom yearly recurrence and its original calendar anchor", async () => {
  const rule = { version: 1, interval: 2, unit: "YEAR", startDate: "2022-10-25" };
  Object.assign(data, {
    slots: [{ eventId: meeting.id, seriesId: "yearly" }],
    series: [{ id: "yearly", definition: { rule } }],
  });
  render(<MeetingDialog calendarId="local" date={date} mode="recurrence" meeting={meeting} onClose={vi.fn()} />);
  expect(screen.getByRole("combobox", { name: "Единица повторения" })).toHaveTextContent("лет");
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  await waitFor(() =>
    expect(submit.mock.calls[0][0]).toMatchObject({ kind: "setRecurrence", id: meeting.id, definition: { rule } }),
  );
});

it("retries a failed refresh after commit without writing a second time", async () => {
  const close = vi.fn();
  submit.mockImplementationOnce(async (_change, committed) => {
    committed();
    throw Error("snapshot");
  });
  render(<MeetingDialog calendarId="local" date={date} mode="create" onClose={close} />);
  fireEvent.change(screen.getByLabelText("Название"), { target: { value: "План" } });
  fireEvent.click(screen.getByRole("button", { name: "Создать встречу" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Изменения сохранены");
  expect(screen.getByLabelText("Название")).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(reload).toHaveBeenCalledOnce();
  expect(submit).toHaveBeenCalledOnce();
});

it("keeps a remote draft and the original validator until explicit refresh", async () => {
  const davWrite = { etag: '"a"', revision: "grant", recurring: false, update: true, delete: false, hasGuests: true };
  const remote = { ...meeting, id: "remote-id", calendarId: "remote", davWrite, readOnly: true };
  const send = vi
    .spyOn(local, "calendarWrite")
    .mockResolvedValueOnce({ problem: "conflict" })
    .mockResolvedValue({ phase: "confirmed" });
  vi.spyOn(local, "snapshot").mockResolvedValue({
    events: [{ ...remote, davWrite: { ...davWrite, etag: '"b"' } }],
  } as unknown as import("@/model").Snapshot);
  const close = vi.fn();
  const props = { calendarId: "remote", date, mode: "move" as const, onClose: close };
  const view = render(<MeetingDialog {...props} meeting={remote} />);
  view.rerender(<MeetingDialog {...props} meeting={{ ...remote, davWrite: { ...davWrite, etag: '"b"' } }} />);
  const save = screen.getByRole("button", { name: "Сохранить" });
  expect(save).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Draft" } });
  fireEvent.click(screen.getByRole("checkbox", { name: /Подтверждаю/ }));
  fireEvent.click(save);
  await screen.findByText(/Встреча изменилась/);
  expect(send.mock.calls[0][1].expectedEtag).toBe('"a"');
  expect(save).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Обновить данные" }));
  await screen.findByText(/Данные обновлены/);
  expect(screen.getByLabelText("Название")).toHaveValue("Draft");
  expect(send.mock.calls[1][1].refresh).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", { name: /Подтверждаю/ }));
  fireEvent.click(save);
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(send.mock.calls[2][1].expectedEtag).toBe('"b"');
  expect(submit).not.toHaveBeenCalled();
});
it("checks an uncertain create without a local fallback or redispatch", async () => {
  const send = vi.spyOn(local, "calendarWrite").mockResolvedValue({ phase: "unknown" });
  const check = vi.spyOn(local, "calendarReceipt").mockResolvedValue({ phase: "confirmed" });
  const close = vi.fn();
  render(<MeetingDialog calendarId="remote" date={date} mode="create" initialAllDay onClose={close} />);
  fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Draft" } });
  fireEvent.click(screen.getByRole("button", { name: "Создать встречу" }));
  fireEvent.click(await screen.findByRole("button", { name: "Проверить результат" }));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(check).toHaveBeenCalledWith("workspace", send.mock.calls[0][1]);
  expect(send).toHaveBeenCalledOnce();
  expect(submit).not.toHaveBeenCalled();
});

it("unlocks the original draft only after fencing an undelivered IPC command", async () => {
  const send = vi
    .spyOn(local, "calendarWrite")
    .mockRejectedValueOnce(Error("ipc"))
    .mockResolvedValue({ phase: "confirmed" });
  const check = vi
    .spyOn(local, "calendarReceipt")
    .mockRejectedValueOnce(Error("sqlite"))
    .mockResolvedValue({ phase: "failed", problem: "notAccepted" });
  const close = vi.fn();
  render(<MeetingDialog calendarId="remote" date={date} mode="create" initialAllDay onClose={close} />);
  const title = screen.getByLabelText("Название");
  fireEvent.change(title, { target: { value: "Draft" } });
  const save = screen.getByRole("button", { name: "Создать встречу" });
  fireEvent.click(save);
  const button = await screen.findByRole("button", { name: "Проверить результат" });
  fireEvent.click(button);
  await screen.findByText(/Не удалось обновить календарь/);
  expect(title).toBeDisabled();
  fireEvent.click(button);
  await waitFor(() => expect(save).toBeEnabled());
  expect(title).toHaveValue("Draft");
  expect(check).toHaveBeenLastCalledWith("workspace", send.mock.calls[0][1]);
  expect(send).toHaveBeenCalledOnce();
  fireEvent.click(save);
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(send.mock.calls[1][1].requestId).not.toBe(send.mock.calls[0][1].requestId);
});
it("reloads a confirmed external save without issuing a second write", async () => {
  const send = vi.spyOn(local, "calendarWrite").mockResolvedValue({ phase: "confirmed" });
  reload.mockRejectedValueOnce(Error("snapshot")).mockResolvedValue(undefined);
  const close = vi.fn();
  render(<MeetingDialog calendarId="remote" date={date} mode="create" initialAllDay onClose={close} />);
  fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Draft" } });
  fireEvent.click(screen.getByRole("button", { name: "Создать встречу" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Изменения сохранены");
  fireEvent.click(screen.getByRole("button", { name: "Обновить данные" }));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(send).toHaveBeenCalledOnce();
});

it("checks a lost response in the original workspace and preserves a refused draft", async () => {
  const send = vi.spyOn(local, "calendarWrite").mockRejectedValue(Error("ipc"));
  const check = vi
    .spyOn(local, "calendarReceipt")
    .mockResolvedValueOnce({ phase: "sent" })
    .mockResolvedValue({ phase: "failed", problem: "unsupported" });
  const props = { calendarId: "remote", date, mode: "create" as const, initialAllDay: true, onClose: vi.fn() };
  const view = render(<MeetingDialog {...props} />);
  const title = screen.getByLabelText("Название");
  fireEvent.change(title, { target: { value: "Draft" } });
  fireEvent.click(screen.getByRole("button", { name: "Создать встречу" }));
  const button = await screen.findByRole("button", { name: "Проверить результат" });
  data.workspace = "other";
  view.rerender(<MeetingDialog {...props} />);
  fireEvent.click(button);
  await waitFor(() => expect(button).toBeEnabled());
  expect(title).toBeDisabled();
  fireEvent.click(button);
  await screen.findByText(/часовой пояс в исходном календаре/);
  expect(title).toHaveValue("Draft");
  expect(title).toBeEnabled();
  expect(screen.getByRole("button", { name: "Создать встречу" })).toBeDisabled();
  expect(check).toHaveBeenLastCalledWith("workspace", send.mock.calls[0][1]);
  expect(send).toHaveBeenCalledOnce();
});

it("requires an explicit rule change before replacing an imported series", async () => {
  Object.assign(data, { slots: [], series: [] });
  const imported = { ...meeting, icsSeries: "imported" };
  render(<MeetingDialog calendarId="local" date={date} mode="recurrence" meeting={imported} onClose={vi.fn()} />);
  const save = screen.getByRole("button", { name: "Заменить правило" });
  expect(save).toBeDisabled();
  expect(screen.getByText(/Новое правило заменит/)).toBeVisible();
  expect(submit).not.toHaveBeenCalled();
  const choice = screen.getByRole("combobox", { name: "Повторение" });
  fireEvent.keyDown(choice, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: "Каждую неделю" }));
  expect(save).toBeEnabled();
  fireEvent.click(save);
  await waitFor(() =>
    expect(submit.mock.calls[0][0]).toMatchObject({
      kind: "setRecurrence",
      id: meeting.id,
      definition: { rule: { unit: "WEEK" } },
    }),
  );
});

it.each([
  ["Asia/Kathmandu", "2026-03-07T03:15:30.000Z", "2026-03-07T04:15:42.000Z", "09:00", "10:00"],
  ["America/New_York", "2026-11-01T06:15:00.000Z", "2026-11-01T06:45:00.000Z", "01:15", "01:45"],
])(
  "derives the rule from the imported wall minutes in %s without moving the seed",
  async (timeZone, start, end, startTime, endTime) => {
    Object.assign(data, { slots: [], series: [] });
    const imported = { ...meeting, icsSeries: "imported", timeZone, start, end, allDay: false };
    render(<MeetingDialog calendarId="local" date={date} mode="recurrence" meeting={imported} onClose={vi.fn()} />);
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Повторение" }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "Каждую неделю" }));
    submit.mockRejectedValueOnce("conflict");
    fireEvent.click(screen.getByRole("button", { name: "Заменить правило" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("На одну дату приходится несколько встреч");
    expect(submit).toHaveBeenCalledOnce();
    expect(submit.mock.calls[0][0]).toMatchObject({
      kind: "setRecurrence",
      id: meeting.id,
      definition: {
        timeZone,
        startTime,
        endTime,
        endDayOffset: 0,
        rule: { unit: "WEEK", startDate: start.slice(0, 10) },
      },
    });
  },
);
