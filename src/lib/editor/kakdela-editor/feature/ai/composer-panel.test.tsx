import { setLanguage } from "@/i18n";
setLanguage("ru");
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ComposerPanel } from "./composer-panel";
import { actions, isSubmenu } from "./actions";
import { AI_MAX_INSTRUCTION_CHARS } from "@/lib/ai/types";

afterEach(cleanup);
const props = () => ({
  scope: "document" as const,
  scopeId: "scope",
  kind: "transformation" as const,
  onKindChange: vi.fn(),
  isEditorTarget: () => false,
  onClose: vi.fn(),
  onConfirm: vi.fn(),
});
const input = () => screen.getByRole("textbox", { name: "Инструкция для ИИ" });
const more = () => fireEvent.click(screen.getByRole("button", { name: "Ещё действия ИИ" }));

it("submits custom generation as continuation and keeps transformation prompts distinct", () => {
  const callbacks = props();
  const { rerender } = render(<ComposerPanel {...callbacks} kind="continuation" />);
  expect(input()).toHaveAccessibleDescription(/Вставка в текущую позицию/);
  expect(screen.queryByRole("button", { name: "Улучшить текст" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Продолжить мысль" }));
  expect(callbacks.onConfirm).toHaveBeenLastCalledWith(expect.any(String), "Продолжаю мысль", "continuation");
  fireEvent.change(input(), { target: { value: "Сформулируй вывод" } });
  fireEvent.keyDown(input(), { key: "Enter" });
  expect(callbacks.onConfirm).toHaveBeenLastCalledWith("Сформулируй вывод", "Выполняю инструкцию", "continuation");
  rerender(<ComposerPanel {...callbacks} />);
  expect(screen.getByPlaceholderText("Что сделать с заметкой?")).toHaveValue("Сформулируй вывод");
  fireEvent.keyDown(input(), { key: "Enter" });
  expect(callbacks.onConfirm).toHaveBeenLastCalledWith("Сформулируй вывод", "Выполняю инструкцию", "transformation");
});

it("keeps two shortcuts visible and all remaining presets executable through More", () => {
  const callbacks = props();
  render(<ComposerPanel {...callbacks} />);
  const shortcuts = screen.getByRole("group", { name: "Действия ИИ" });
  expect(within(shortcuts).getAllByRole("button")).toHaveLength(3);
  for (const item of actions) {
    if (item.id !== "improve" && item.id !== "grammar") more();
    fireEvent.click(screen.getByRole("button", { name: item.label }));
    if (isSubmenu(item)) {
      for (const option of item.items) {
        fireEvent.click(screen.getByRole("button", { name: option.label }));
        expect(callbacks.onConfirm).toHaveBeenLastCalledWith(option.prompt, option.streamingLabel, option.kind);
      }
      fireEvent.click(screen.getByRole("button", { name: "Назад к действиям ИИ" }));
    } else expect(callbacks.onConfirm).toHaveBeenLastCalledWith(item.prompt, item.streamingLabel, item.kind);
    // The real editor unmounts the composer on execution.
    cleanup();
    render(<ComposerPanel {...callbacks} />);
  }
});

it("retains prompt and accessible scope when switching mode or selection", () => {
  const callbacks = props();
  const { rerender } = render(<ComposerPanel {...callbacks} />);
  fireEvent.change(input(), { target: { value: "Мой запрос" } });
  fireEvent.click(screen.getByRole("button", { name: "Режим ИИ: Изменить заметку" }));
  fireEvent.click(screen.getByRole("button", { name: /Написать здесь/ }));
  expect(callbacks.onKindChange).toHaveBeenCalledWith("continuation");
  expect(input()).toHaveValue("Мой запрос");
  rerender(<ComposerPanel {...callbacks} scope="selection" />);
  expect(input()).toHaveAccessibleDescription(/Выделенный текст/);
  expect(screen.queryByRole("button", { name: /Режим ИИ:/ })).toBeNull();
  fireEvent.keyDown(input(), { key: "Enter" });
  expect(callbacks.onConfirm).toHaveBeenLastCalledWith("Мой запрос", "Выполняю инструкцию", "transformation");
});

it("resets hidden presets and search after typing, and handles no search results", () => {
  render(<ComposerPanel {...props()} />);
  more();
  fireEvent.click(screen.getByRole("button", { name: "Изменить тон…" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Найти тон…" }), { target: { value: "zzzz" } });
  expect(screen.getByText("Ничего не найдено")).toBeVisible();
  fireEvent.change(input(), { target: { value: "x" } });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("group", { name: "Действия ИИ" })).toBeNull();
  fireEvent.change(input(), { target: { value: "" } });
  more();
  fireEvent.click(screen.getByRole("button", { name: "Изменить тон…" }));
  expect(screen.getByRole("textbox", { name: "Найти тон…" })).toHaveValue("");
  expect(screen.getByRole("button", { name: "Профессиональный" })).toBeVisible();
});

it("Enter submits, while Shift+Enter and composition Enter do not", () => {
  const callbacks = props();
  render(<ComposerPanel {...callbacks} />);
  fireEvent.change(input(), { target: { value: "Первый\nВторой" } });
  fireEvent.keyDown(input(), { key: "Enter", shiftKey: true });
  fireEvent.keyDown(input(), { key: "Enter", isComposing: true });
  fireEvent.keyDown(input(), { key: "Enter", keyCode: 229 });
  expect(callbacks.onConfirm).not.toHaveBeenCalled();
  fireEvent.keyDown(input(), { key: "Enter" });
  expect(callbacks.onConfirm).toHaveBeenCalledExactlyOnceWith(
    "Первый\nВторой",
    "Выполняю инструкцию",
    "transformation",
  );
});

it("retains a failed instruction and rejects an oversized edited prompt", () => {
  const callbacks = props();
  render(<ComposerPanel {...callbacks} initialPrompt="Сохранённая инструкция" />);
  expect(input()).toHaveValue("Сохранённая инструкция");
  fireEvent.change(input(), { target: { value: "Я".repeat(AI_MAX_INSTRUCTION_CHARS + 1) } });
  expect(input()).toBeInvalid();
  expect(screen.getByRole("button", { name: "Отправить инструкцию" })).toBeDisabled();
  fireEvent.keyDown(input(), { key: "Enter" });
  expect(callbacks.onConfirm).not.toHaveBeenCalled();
  fireEvent.change(input(), { target: { value: "Исправленная инструкция" } });
  fireEvent.click(screen.getByRole("button", { name: "Отправить инструкцию" }));
  expect(callbacks.onConfirm).toHaveBeenCalledExactlyOnceWith(
    "Исправленная инструкция",
    "Выполняю инструкцию",
    "transformation",
  );
});
