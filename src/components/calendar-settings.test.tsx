// KakDela CalendarSettings controller cases against Plumb's typed native adapter.
import { cleanup, fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, it, expect, vi } from "vitest";
import { setLanguage } from "@/i18n";
import { CalendarSettings } from "./calendar-settings";
const host = vi.hoisted(() => vi.fn());
vi.mock("@/platform", () => ({ local: { calendarAccounts: host, onCalendars: async () => () => {} } }));
const other = {
  provider: "CALDAV",
  account: "me@example.test",
  serverUrl: "https://example.test",
  selectedCalendarIds: ["work"],
  revision: "a",
  calendars: [{ id: "work", name: "Работа" }],
};
const yandex = {
  provider: "YANDEX",
  account: "person@company.test",
  revision: "b",
  selectedCalendarIds: [],
  calendars: [{ id: "y", name: "Личное" }],
};
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));
beforeEach(() => {
  setLanguage("ru");
  host.mockReset().mockResolvedValue({ integrations: [other] });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it("connects Yandex 360 without asking for a server and retains the other account", async () => {
  const storage = vi.spyOn(Storage.prototype, "setItem");
  render(<CalendarSettings workspace="ws" />);
  await click("Подключить Яндекс Календарь");
  expect(screen.getByRole("link", { name: "Создать пароль приложения" }).getAttribute("href")).toBe(
    "https://id.yandex.ru/security/app-passwords",
  );
  expect(screen.queryByLabelText("Адрес сервера")).toBeNull();
  fill("Логин", yandex.account);
  fill("Пароль приложения", "synthetic");
  host.mockResolvedValue({ integrations: [other, yandex] });
  await click("Подключить");
  expect(await screen.findByText(yandex.account)).toBeTruthy();
  expect(screen.getByText(other.account)).toBeTruthy();
  expect(screen.queryByLabelText("Пароль приложения")).toBeNull();
  expect(host).toHaveBeenCalledWith("ws", {
    kind: "connect",
    provider: "YANDEX",
    login: yandex.account,
    password: "synthetic",
  });
  expect(storage).not.toHaveBeenCalled();
});
it("clears rejected secrets and keeps the login and independent selection", async () => {
  render(<CalendarSettings workspace="ws" />);
  await click("Подключить Яндекс Календарь");
  fill("Логин", yandex.account);
  fill("Пароль приложения", "wrong");
  host.mockResolvedValueOnce({ problem: "unauthorized" });
  await click("Подключить");
  expect((await screen.findByRole("alert")).textContent).toContain("Неверный логин");
  expect((screen.getByLabelText("Пароль приложения") as HTMLInputElement).value).toBe("");
  expect((screen.getByLabelText("Логин") as HTMLInputElement).value).toBe(yandex.account);
  fireEvent.click(screen.getByRole("checkbox", { name: "Работа" }));
  expect(host).toHaveBeenCalledWith("ws", {
    kind: "select",
    provider: "CALDAV",
    calendar: "work",
    revision: "a",
    selected: false,
  });
});
it("reports unsafe addresses in place and preserves the supplied URL", async () => {
  host.mockResolvedValue({ integrations: [] });
  render(<CalendarSettings workspace="ws" />);
  await click("Подключить другой CalDAV");
  const server = "https://127.0.0.1/calendar";
  fill("Адрес сервера", server);
  fill("Логин", "person");
  fill("Пароль или пароль приложения", "secret");
  host.mockResolvedValueOnce({ problem: "unsafe" });
  await click("Подключить");
  expect((await screen.findByRole("alert")).textContent).toContain("HTTPS");
  expect(host).toHaveBeenCalledWith("ws", {
    kind: "connect",
    provider: "CALDAV",
    server,
    login: "person",
    password: "secret",
  });
  expect((screen.getByLabelText("Адрес сервера") as HTMLInputElement).value).toBe(server);
});
it("disconnects only the requested source and offers retry after a load failure", async () => {
  host
    .mockRejectedValueOnce(Error())
    .mockResolvedValueOnce({ integrations: [other, { ...yandex, needsReconnect: true }] });
  render(<CalendarSettings workspace="ws" />);
  await click("Повторить");
  const region = within(await screen.findByRole("region", { name: "Яндекс Календарь" }));
  expect(region.getByText("Нужно подключить заново")).toBeTruthy();
  fireEvent.click(region.getByRole("button", { name: "Отключить" }));
  expect(host).toHaveBeenCalledWith("ws", { kind: "disconnect", provider: "YANDEX", revision: "b" });
  await waitFor(() => expect(screen.queryByText(yandex.account)).toBeNull());
  expect(screen.getByText(other.account)).toBeTruthy();
});

it.each(["ru", "en"] as const)(
  "keeps the previous success visible beside every calendar status (%s)",
  async (language) => {
    setLanguage(language);
    const ru = language === "ru";
    const names = ["Pending", "Current", "Stale", "Failed", "Lost", "Excluded"];
    const calendars = names.map((name, i) => ({
      name,
      id: String(i),
      available: i !== 4,
      fresh: i === 1,
      problem: i === 3 ? "format" : null,
      lastSuccess: i === 0 ? null : 1700000000,
    }));
    host.mockResolvedValue({ integrations: [{ ...other, calendars, selectedCalendarIds: ["0", "1", "2", "3", "4"] }] });
    render(<CalendarSettings workspace="ws" />);
    const labels = ru
      ? [
          "Первая синхронизация ещё не завершена",
          "Данные за 30 прошедших и 90 ближайших дней обновлены",
          "Данные могут быть неполными или устаревшими",
          "Сервер вернул неполные данные календаря.",
          "Календарь больше недоступен",
          "Календарь не выбран",
        ]
      : [
          "Initial sync pending",
          "Updated for the past 30 and next 90 days",
          "Data may be incomplete or out of date",
          "The server returned incomplete calendar data.",
          "Calendar no longer available",
          "Calendar not selected",
        ];
    for (const [i, name] of names.entries()) {
      const row = (await screen.findByRole("checkbox", { name })).closest("label");
      expect(row?.textContent).toContain(labels[i]);
      expect(row?.querySelector("time")?.dateTime).toBe(i === 0 ? undefined : new Date(1700000000000).toISOString());
    }
  },
);
it("distinguishes confirmed revocation from temporary loss without exposing provider text", async () => {
  host.mockResolvedValue({
    integrations: [
      { ...other, needsReconnect: true, error: "revoked" },
      { ...yandex, error: "https://private.test/detail" },
    ],
  });
  render(<CalendarSettings workspace="ws" />);
  expect(await screen.findByText("Сервис отозвал доступ к аккаунту. Встречи скрыты.")).toBeTruthy();
  expect(screen.getByText("Не удалось обновить календарь")).toBeTruthy();
  expect(screen.queryByText(/private.test/)).toBeNull();
});

it.each(["ru", "en"] as const)("shows independent DAV actions and pending writes in %s", async (language) => {
  setLanguage(language);
  const calendars = [
    { id: "a", name: "Team", available: true, rights: { known: true, create: true, update: true, delete: false } },
    {
      id: "b",
      name: "Archive",
      available: true,
      rights: { known: true, create: false, update: false, delete: true },
      writePhase: "unknown",
    },
    { id: "c", name: "Guest", available: true },
  ];
  host.mockResolvedValue({ integrations: [{ ...other, calendars, selectedCalendarIds: ["a", "b", "c"] }] });
  render(<CalendarSettings workspace="ws" />);
  expect(await screen.findByText(language === "ru" ? "Создание · Изменение" : "Create · Edit")).toBeTruthy();
  expect(screen.getByText(language === "ru" ? "Удаление" : "Delete")).toBeTruthy();
  expect(screen.getByText(language === "ru" ? "Только чтение" : "Read only")).toBeTruthy();
  expect(screen.getByText(language === "ru" ? /Результат неизвестен/ : /unknown/i)).toBeTruthy();
});

it("grants only selected calendars, retries a failed update and can revoke without disconnecting", async () => {
  const initial = {
    ...other,
    chatRevision: "off",
    chatCalendarIds: [],
    calendars: [
      { id: "work", name: "Работа", available: true },
      { id: "home", name: "Дом", available: true },
    ],
  };
  const partial = { ...initial, chatRevision: "one", selectedCalendarIds: ["work", "home"], chatCalendarIds: ["work"] };
  host.mockResolvedValue({ integrations: [initial] });
  render(<CalendarSettings workspace="ws" />);
  const control = await screen.findByRole("switch", { name: /Использовать встречи в Чате/ });
  expect(control.getAttribute("aria-checked")).toBe("false");
  host.mockResolvedValue({ integrations: [partial] });
  fireEvent.click(control);
  await screen.findByText(/Новые календари/);
  expect(host).toHaveBeenCalledWith("ws", {
    provider: "CALDAV",
    kind: "chatAccess",
    revision: "a",
    expected: "off",
    calendars: ["work"],
  });
  host.mockRejectedValueOnce(Error());
  await click("Обновить разрешение");
  await screen.findByText("Не удалось сохранить доступ Чата.");
  host.mockResolvedValue({ integrations: [{ ...partial, chatRevision: "both", chatCalendarIds: ["work", "home"] }] });
  await click("Повторить");
  await waitFor(() => expect(screen.queryByText(/Новые календари/)).toBeNull());
  expect(host).toHaveBeenCalledWith("ws", expect.objectContaining({ expected: "one", calendars: ["work", "home"] }));
  host.mockResolvedValue({ integrations: [initial] });
  fireEvent.click(control);
  await waitFor(() => expect(control.getAttribute("aria-checked")).toBe("false"));
  expect(host).toHaveBeenCalledWith("ws", expect.objectContaining({ expected: "both", calendars: [] }));
});
