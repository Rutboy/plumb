import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MeetingFolderSettings } from "./meeting-folder-settings";

import { setLanguage } from "@/i18n";
const mocks = { create: vi.fn(), save: vi.fn(), load: vi.fn() };
const services = { load: mocks.load, select: mocks.save, create: mocks.create };
const folder = { id: "10000000-0000-4000-8000-000000000001", name: "Работа", parentId: null, area: "NOTES" };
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
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
  mocks.load.mockResolvedValue({ folders: [folder], folderId: null, canEdit: true });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setLanguage("en");
});

it("shows a loading placeholder rather than a pretend root selection", () => {
  mocks.load.mockImplementation(() => new Promise(() => {}));
  render(<MeetingFolderSettings services={services} />);
  expect(screen.getByRole("combobox", { name: "Папка для заметок встреч" })).toBeDisabled();
  expect(screen.getByText("Загрузка папок…")).toBeVisible();
  expect(screen.queryByText("Заметки — корень")).not.toBeInTheDocument();
});

it("preserves a new-folder draft across section navigation without reloading", async () => {
  const view = render(<MeetingFolderSettings services={services} visible={false} />);
  expect(mocks.load).not.toHaveBeenCalled();
  view.rerender(<MeetingFolderSettings services={services} visible />);
  const select = screen.getByRole("combobox", { name: "Папка для заметок встреч" });
  await waitFor(() => expect(select).toBeEnabled());
  fireEvent.click(select);
  fireEvent.click(screen.getByRole("button", { name: "Новая папка…" }));
  fireEvent.change(screen.getByLabelText("Название новой папки"), { target: { value: "Заметки команды" } });
  const calls = mocks.load.mock.calls.length;
  view.rerender(<MeetingFolderSettings services={services} visible={false} />);
  expect(screen.queryByLabelText("Название новой папки")).not.toBeInTheDocument();
  view.rerender(<MeetingFolderSettings services={services} visible />);
  expect(screen.getByLabelText("Название новой папки")).toHaveValue("Заметки команды");
  expect(mocks.load).toHaveBeenCalledTimes(calls);
});

it("retries the rejected folder selection instead of merely reloading its old value", async () => {
  mocks.save.mockRejectedValueOnce(new Error("Не удалось сохранить папку")).mockResolvedValueOnce({});
  render(<MeetingFolderSettings services={services} />);
  const select = screen.getByRole("combobox", { name: "Папка для заметок встреч" });
  await waitFor(() => expect(select).toBeEnabled());
  fireEvent.click(select);
  fireEvent.click(await screen.findByRole("option", { name: "Работа" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Не удалось сохранить папку");
  fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
  await waitFor(() => expect(select).toHaveTextContent("Работа"));
  expect(mocks.save).toHaveBeenCalledTimes(2);
  expect(mocks.save.mock.calls[1]).toEqual([undefined, folder.id]);
});

it.each([null, folder.id])(
  "creates in the root with selected=%s and retries selection without creating a duplicate",
  async (selected) => {
    const created = { ...folder, id: "10000000-0000-4000-8000-000000000002", name: "Материалы" };
    mocks.create.mockResolvedValue(created);
    mocks.load.mockResolvedValue({ folders: [folder], folderId: selected, canEdit: true });
    mocks.save.mockRejectedValueOnce(new Error("Не удалось сохранить папку")).mockResolvedValueOnce({});
    render(<MeetingFolderSettings services={services} />);
    const select = screen.getByRole("combobox", { name: "Папка для заметок встреч" });
    await waitFor(() => expect(select).toBeEnabled());
    fireEvent.click(select);
    fireEvent.click(await screen.findByRole("button", { name: "Новая папка…" }));
    fireEvent.change(screen.getByLabelText("Название новой папки"), { target: { value: "Материалы" } });
    fireEvent.click(screen.getByRole("button", { name: "Создать и выбрать" }));
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
    await waitFor(() => expect(select).toHaveTextContent("Материалы"));
    expect(mocks.create).toHaveBeenCalledOnce();
    expect(mocks.create).toHaveBeenCalledWith("Материалы", null);
    expect(mocks.save).toHaveBeenCalledTimes(2);
    expect(mocks.save.mock.calls[1]).toEqual([undefined, created.id]);
  },
);

it("finds a nested folder by its full path, ignoring case, among many folders", async () => {
  const child = { ...folder, id: "10000000-0000-4000-8000-000000000002", name: "Дизайн", parentId: folder.id };
  mocks.load.mockResolvedValue({
    folders: [
      folder,
      child,
      ...Array.from({ length: 60 }, (_, index) => ({ ...folder, id: `other-${index}`, name: `Папка ${index}` })),
    ],
    folderId: null,
    canEdit: true,
  });
  mocks.save.mockResolvedValue({});
  render(<MeetingFolderSettings services={services} />);
  const select = screen.getByRole("combobox", { name: "Папка для заметок встреч" });
  await waitFor(() => expect(select).toBeEnabled());
  fireEvent.click(select);
  const search = screen.getByRole("combobox", { name: "Поиск папок" });
  expect(search).toHaveFocus();
  fireEvent.change(search, { target: { value: "  РАБОТА / ДИЗ  " } });
  expect(screen.getAllByRole("option")).toHaveLength(1);
  fireEvent.keyDown(search, { key: "ArrowDown" });
  fireEvent.keyDown(search, { key: "Enter" });
  await waitFor(() => expect(select).toHaveTextContent("Работа / Дизайн"));
  expect(mocks.save).toHaveBeenCalledWith(undefined, child.id);
  fireEvent.click(select);
  expect(screen.getByRole("combobox", { name: "Поиск папок" })).toHaveValue("");
  expect(screen.getAllByRole("option")).toHaveLength(63);
});

it("keeps creation first and available with no search results, without the location explanation", async () => {
  render(<MeetingFolderSettings services={services} />);
  const select = screen.getByRole("combobox", { name: "Папка для заметок встреч" });
  await waitFor(() => expect(select).toBeEnabled());
  fireEvent.click(select);
  const create = screen.getByRole("button", { name: "Новая папка…" });
  expect(
    create.compareDocumentPosition(screen.getAllByRole("option")[0]) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  fireEvent.change(screen.getByRole("combobox", { name: "Поиск папок" }), { target: { value: "Нет такой папки" } });
  expect(screen.getByText("Папки не найдены")).toBeVisible();
  expect(screen.queryByRole("option")).not.toBeInTheDocument();
  fireEvent.click(create);
  expect(screen.getByLabelText("Название новой папки")).toHaveFocus();
  expect(screen.queryByText(/Папка появится/)).not.toBeInTheDocument();
});

it("can select the root after searching and closes on Escape without saving", async () => {
  mocks.load.mockResolvedValue({ folders: [folder], folderId: folder.id, canEdit: true });
  mocks.save.mockResolvedValue({});
  render(<MeetingFolderSettings services={services} />);
  const select = screen.getByRole("combobox", { name: "Папка для заметок встреч" });
  await waitFor(() => expect(select).toBeEnabled());
  fireEvent.click(select);
  fireEvent.change(screen.getByRole("combobox", { name: "Поиск папок" }), { target: { value: "корень" } });
  fireEvent.click(screen.getByRole("option", { name: "Сохранять в корень" }));
  await waitFor(() => expect(select).toHaveTextContent("Сохранять в корень"));
  expect(mocks.save).toHaveBeenCalledWith(undefined, null);
  fireEvent.click(select);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("combobox", { name: "Поиск папок" })).not.toBeInTheDocument();
  expect(mocks.save).toHaveBeenCalledOnce();
});
