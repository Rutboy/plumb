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
