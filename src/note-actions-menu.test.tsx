import { fireEvent, screen, waitFor } from "@testing-library/dom";
import { act, type ReactNode, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tFor } from "./i18n";
import type { MarkdownCommandControl } from "./lib/editor/kakdela-editor";
import type { Note } from "./model";
import { NoteActionsMenu } from "./note-actions-menu";

// KakDela components/note-actions-menu.test.tsx, desktop with the local template snapshot.
// Delayed-response identity switching and canceling a pending submenu read depend on an HTTP template lookup.
// The mobile same-panel Back case belongs to the web shell. Local freshness is tested below without a fake read.
const id = "10000000-0000-4000-8000-000000000001";
const note = (fields: Pick<Note, "id"> & Partial<Note>): Note => ({
  title: "Daily",
  markdown: "## Body",
  revision: 1,
  updatedAt: "",
  folderId: null,
  day: null,
  deletedAt: null,
  area: "templates",
  ...fields,
});

let mounted: { root: Root; host: HTMLElement } | undefined;
let originalScrollIntoView: PropertyDescriptor | undefined;

function control(empty: boolean) {
  return {
    captureSelection: vi.fn(),
    isEmpty: () => empty,
    applyMarkdown: vi.fn().mockReturnValue(true),
    focus: vi.fn(),
  } satisfies MarkdownCommandControl;
}

async function render(view: ReactNode) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  mounted = { root, host };
  await act(async () => root.render(view));
}

async function cleanup() {
  if (!mounted) return;
  const { root, host } = mounted;
  mounted = undefined;
  await act(async () => root.unmount());
  host.remove();
}

async function renderMenu(commands: MarkdownCommandControl, notes = [note({ id })], currentId = "another-note") {
  function Fixture({ currentNotes }: { currentNotes: Note[] }) {
    const trigger = useRef<HTMLButtonElement>(null);
    return (
      <>
        <NoteActionsMenu
          currentId={currentId}
          notes={currentNotes}
          language="ru"
          readOnly={false}
          draft={false}
          ready
          exporting={false}
          trigger={trigger}
          commands={() => commands}
          applyMarkdown={commands.applyMarkdown}
          exportMarkdown={vi.fn()}
          openHistory={vi.fn()}
          openConnections={vi.fn()}
          openDelete={vi.fn()}
          restore={vi.fn()}
          removePermanently={vi.fn()}
          t={tFor("ru")}
        />
        <textarea aria-label="Редактор" />
      </>
    );
  }
  await render(<Fixture currentNotes={notes} />);
  return (currentNotes: Note[]) => act(async () => mounted?.root.render(<Fixture currentNotes={currentNotes} />));
}

const trigger = () => screen.getByRole("button", { name: "Действия заметки" });
const click = (element: HTMLElement) =>
  act(async () => {
    fireEvent.click(element);
  });

async function openTemplates() {
  await act(async () => {
    fireEvent.keyDown(trigger(), { key: "Enter" });
  });
  await click(await screen.findByRole("menuitem", { name: "Шаблоны" }));
}

describe("note template actions", () => {
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    originalScrollIntoView = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
    Object.defineProperty(Element.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
  });

  afterEach(async () => {
    await cleanup();
    if (originalScrollIntoView) Object.defineProperty(Element.prototype, "scrollIntoView", originalScrollIntoView);
    else Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    vi.unstubAllGlobals();
  });

  it.each([false, true])(
    "restores focus after dismissal without stealing a later editor focus: %s",
    async (focusEditor) => {
      await renderMenu(control(true));
      const menuTrigger = trigger();
      await act(async () => {
        fireEvent.keyDown(menuTrigger, { key: "Enter" });
      });
      const menu = await screen.findByRole("menu");
      act(() => {
        fireEvent.keyDown(menu, { key: "Escape" });
      });
      if (focusEditor) screen.getByRole("textbox", { name: "Редактор" }).focus();
      await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(focusEditor ? screen.getByRole("textbox", { name: "Редактор" }) : menuTrigger).toHaveFocus();
    },
  );

  it("always exposes templates, including the unconfigured and empty-folder states", async () => {
    const commands = control(true);
    await renderMenu(commands, []);
    await openTemplates();
    expect(await screen.findByText("Шаблонов пока нет.")).toBeVisible();
    expect(commands.captureSelection).toHaveBeenCalledOnce();
  });

  it("applies to empty content directly, uses body only, and returns focus", async () => {
    const commands = control(true);
    await renderMenu(commands);
    await openTemplates();
    await click(await screen.findByRole("menuitem", { name: "Daily" }));
    await waitFor(() => expect(commands.applyMarkdown).toHaveBeenCalledWith("## Body", "replace"));
    expect(screen.queryByRole("dialog", { name: "Применить шаблон" })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Шаблоны" })).not.toBeInTheDocument();
    await waitFor(() => expect(commands.focus).toHaveBeenCalledOnce());
  });

  it.each(["replace", "insert"] as const)(
    "asks for nonempty content and applies %s after focus leaves the editor",
    async (mode) => {
      const commands = control(false);
      await renderMenu(commands);
      await openTemplates();
      await click(await screen.findByRole("menuitem", { name: "Daily" }));
      expect(await screen.findByRole("dialog", { name: "Применить шаблон" })).toBeVisible();
      expect(commands.applyMarkdown).not.toHaveBeenCalled();
      await click(
        screen.getByRole("button", { name: mode === "replace" ? "Заменить текст" : "Вставить в позицию курсора" }),
      );
      expect(commands.applyMarkdown).toHaveBeenCalledWith("## Body", mode);
      expect(commands.captureSelection).toHaveBeenCalledOnce();
    },
  );

  it("excludes the current note and accepts an empty template", async () => {
    const commands = control(false);
    await renderMenu(commands, [note({ id })], id);
    await openTemplates();
    expect(await screen.findByText("Шаблонов пока нет.")).toBeVisible();
    await cleanup();
    await renderMenu(commands, [note({ id, markdown: "" })]);
    await openTemplates();
    await click(await screen.findByRole("menuitem", { name: "Daily" }));
    await click(screen.getByRole("button", { name: "Заменить текст" }));
    expect(commands.applyMarkdown).toHaveBeenCalledWith("", "replace");
  });

  it("keeps search in the submenu and filters titles including unnamed notes", async () => {
    await renderMenu(control(true), [note({ id: "first", title: "Первый план" }), note({ id: "second", title: "" })]);
    await openTemplates();
    expect(await screen.findByRole("menuitem", { name: "Без названия" })).toBeVisible();
    const search = screen.getByRole("searchbox", { name: "Найти шаблон" });
    await act(async () => {
      fireEvent.change(search, { target: { value: "ПЛАН" } });
    });
    expect(screen.getByRole("menuitem", { name: "Первый план" })).toBeVisible();
    expect(screen.queryByRole("menuitem", { name: "Без названия" })).not.toBeInTheDocument();
    await act(async () => {
      fireEvent.change(search, { target: { value: "совпадений нет" } });
    });
    expect(screen.getByText("Ничего не найдено")).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("shows the empty-folder state inside the submenu", async () => {
    await renderMenu(control(true), []);
    await openTemplates();
    expect(await screen.findByText("Шаблонов пока нет.")).toBeVisible();
  });

  it("uses the latest local template snapshot while the submenu remains open", async () => {
    const commands = control(true);
    const refresh = await renderMenu(commands, [note({ id, markdown: "Original body" })]);
    await openTemplates();
    expect(await screen.findByRole("menuitem", { name: "Daily" })).toBeVisible();
    await refresh([note({ id, markdown: "Revised body", revision: 2 })]);
    await click(screen.getByRole("menuitem", { name: "Daily" }));
    expect(commands.captureSelection).toHaveBeenCalledOnce();
    expect(commands.applyMarkdown).toHaveBeenCalledExactlyOnceWith("Revised body", "replace");
  });
});
