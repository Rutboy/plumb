import { setLanguage } from "@/i18n";
import { editorViewCtx } from "@milkdown/kit/core";
import { closeHistory, undo, redo, undoDepth, redoDepth } from "@milkdown/kit/prose/history";
import { TextSelection, NodeSelection } from "@milkdown/kit/prose/state";
import { fireEvent, screen, within, waitFor } from "@testing-library/dom";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { KakDelaEditor, type KakDelaEditorConfig } from "../../editor";
import { menuAPI } from "../block-edit/menu";
import { getGroups } from "../block-edit/menu/config";
import {
  applyExternalMarkdown,
  createMarkdownPersistenceController,
  createReliableMarkdownListener,
  replaceMarkdownDiscardingLocalDraft,
} from "@/lib/editor/milkdown-reliability";

const editors: KakDelaEditor[] = [];
beforeEach(() => {
  setLanguage("ru");
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: () => [new DOMRect(0, 0, 10, 18)],
  });
});
afterEach(async () => {
  setLanguage("en");
  await Promise.all(editors.splice(0).map((editor) => editor.destroy()));
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function create(markdown: string, config: Partial<KakDelaEditorConfig> = {}) {
  const root = document.createElement("div");
  root.className = "kakdela-editor is-mobile-experience";
  document.body.append(root);
  const editor = new KakDelaEditor({ root, experience: "mobile", initialValue: markdown, ...config });
  editors.push(editor);
  await editor.create();
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  view.setProps({ handleScrollToSelection: () => true });
  view.focus();
  const button = (name: string) =>
    within(root.querySelector<HTMLElement>(".milkdown-top-bar")!).getByRole("button", { name });
  const open = async () => {
    fireEvent.click(button("Добавить блок"));
    return screen.findByRole("menu", { name: "Добавить блок" });
  };
  const choose = async (name: string) => {
    const menu = await open();
    fireEvent.click(
      within(menu).getByRole(
        /список|Цитата|Заголовок|Обычный текст|Врезка/i.test(name) ? "menuitemradio" : "menuitem",
        { name },
      ),
    );
  };
  return { root, editor, view, button, open, choose };
}

it("renders the ordered compact controls", async () => {
  const app = await create("Text");
  expect(
    within(app.root.querySelector<HTMLElement>(".milkdown-top-bar")!)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual([
    "Отменить действие",
    "Повторить действие",
    "Тип блока",
    "Жирный",
    "Курсив",
    "Зачёркнутый",
    "Маркер",
    "Ссылка",
    "Действия блока",
    "Добавить блок",
  ]);
  const tools = within(app.root).getByRole("group", { name: "Инструменты форматирования" });
  expect(within(tools).getAllByRole("button")).toHaveLength(8);
  expect(tools).not.toContainElement(app.button("Добавить блок"));
  expect(app.button("Добавить блок").parentElement).toHaveClass("top-bar-inner");
  expect(app.root.querySelector(".lucide-plus")).not.toBeNull();
  expect(app.root.querySelector(".lucide-undo-2")).not.toBeNull();
  expect(app.root.querySelector(".lucide-redo-2")).not.toBeNull();
});

function tap(button: HTMLElement) {
  for (const phase of ["pointerdown", "pointerup"]) {
    button.dispatchEvent(
      new PointerEvent(phase, {
        bubbles: true,
        cancelable: true,
        button: 0,
        pointerId: 1,
        pointerType: "touch",
        isPrimary: true,
      }),
    );
  }
  fireEvent.click(button, { detail: 1 });
}

it("disables empty history and updates both controls through undo, redo and a new branch", async () => {
  const app = await create("Text");
  const back = app.button("Отменить действие");
  const forward = app.button("Повторить действие");
  const initial = app.view.state;
  for (const button of [back, forward]) {
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("title", button.getAttribute("aria-label"));
    expect(button).not.toHaveAttribute("aria-pressed");
    fireEvent.click(button);
    tap(button);
  }
  expect(app.view.state).toBe(initial);
  app.view.dispatch(app.view.state.tr.insertText("!", 5));
  expect(back).toBeEnabled();
  expect(forward).toBeDisabled();
  fireEvent.click(back);
  expect(app.editor.getMarkdown()).toBe("Text\n");
  expect(back).toBeDisabled();
  expect(forward).toBeEnabled();
  fireEvent.click(forward);
  expect(app.editor.getMarkdown()).toBe("Text!\n");
  expect(back).toBeEnabled();
  expect(forward).toBeDisabled();
  fireEvent.click(back);
  app.view.dispatch(app.view.state.tr.insertText("?", 5));
  expect(forward).toBeDisabled();
  fireEvent.click(forward);
  expect(app.editor.getMarkdown()).toBe("Text?\n");
});

it.each([false, true])(
  "keeps focus and the history selection through touch (range=%s) without compatibility-click replay",
  async (range) => {
    const app = await create("First last");
    app.view.dispatch(app.view.state.tr.insertText("!", 11));
    app.view.dispatch(app.view.state.tr.setSelection(TextSelection.create(app.view.state.doc, 2, range ? 5 : 2)));
    const before = app.view.state;
    app.view.dispatch(closeHistory(app.view.state.tr).insertText("new"));
    const after = app.view.state;
    expect(undoDepth(after)).toBe(2);
    tap(app.button("Отменить действие"));
    expect(app.view.state.doc.eq(before.doc)).toBe(true);
    expect(app.view.state.selection.eq(before.selection)).toBe(true);
    expect(undoDepth(app.view.state)).toBe(1);
    expect(redoDepth(app.view.state)).toBe(1);
    expect(app.view.hasFocus()).toBe(true);
    tap(app.button("Повторить действие"));
    expect(app.view.state.doc.eq(after.doc)).toBe(true);
    expect(app.view.state.selection.eq(after.selection)).toBe(true);
    expect(undoDepth(app.view.state)).toBe(2);
    expect(redoDepth(app.view.state)).toBe(0);
    expect(app.view.hasFocus()).toBe(true);
  },
);

it("rechecks availability if history changes while a touch is held", async () => {
  const app = await create("Text");
  app.view.dispatch(app.view.state.tr.insertText("!", 5));
  const back = app.button("Отменить действие");
  const pointer = { bubbles: true, cancelable: true, button: 0, pointerId: 1, pointerType: "touch", isPrimary: true };
  back.dispatchEvent(new PointerEvent("pointerdown", pointer));
  undo(app.view.state, app.view.dispatch);
  const before = app.view.state;
  back.dispatchEvent(new PointerEvent("pointerup", pointer));
  fireEvent.click(back, { detail: 1 });
  expect(app.view.state).toBe(before);
});

it("emits undo/redo Markdown through autosave and preserves history across a parent echo", async () => {
  const controller = createMarkdownPersistenceController("Text\n");
  const onChange = vi.fn();
  const app = await create("Text", {
    extensions: [createReliableMarkdownListener(controller, () => ({ onChange, onDirty: vi.fn() }))],
  });
  vi.useFakeTimers();
  app.view.dispatch(app.view.state.tr.insertText("!", 5));
  await vi.advanceTimersByTimeAsync(250);
  expect(onChange).toHaveBeenLastCalledWith("Text!\n");
  applyExternalMarkdown(app.editor.editor, controller, "Text!\n");
  expect(app.button("Отменить действие")).toBeEnabled();
  tap(app.button("Отменить действие"));
  await vi.advanceTimersByTimeAsync(250);
  expect(onChange).toHaveBeenLastCalledWith("Text\n");
  applyExternalMarkdown(app.editor.editor, controller, "Text\n");
  expect(app.button("Повторить действие")).toBeEnabled();
  tap(app.button("Повторить действие"));
  await vi.advanceTimersByTimeAsync(250);
  expect(onChange).toHaveBeenLastCalledWith("Text!\n");
  expect(onChange).toHaveBeenCalledTimes(3);
});

it("does not add a clean external update to history or undo its remote content", async () => {
  const controller = createMarkdownPersistenceController("Text\n");
  const app = await create("Text");
  applyExternalMarkdown(app.editor.editor, controller, "Remote\n");
  expect(app.button("Отменить действие")).toBeDisabled();
  expect(app.button("Повторить действие")).toBeDisabled();
  app.view.dispatch(app.view.state.tr.insertText("!", 7));
  tap(app.button("Отменить действие"));
  expect(app.editor.getMarkdown()).toBe("Remote\n");
  expect(app.button("Отменить действие")).toBeDisabled();
  expect(app.button("Повторить действие")).toBeEnabled();
});

it.each([false, true])(
  "refreshes history controls after an explicit document replacement (redo=%s)",
  async (redoBranch) => {
    const app = await create("Text");
    const controller = createMarkdownPersistenceController("Text\n");
    app.view.dispatch(app.view.state.tr.insertText("!", 5));
    if (redoBranch) tap(app.button("Отменить действие"));
    expect(replaceMarkdownDiscardingLocalDraft(app.editor.editor, controller, "Server\n")).toBe(true);
    expect(app.button("Отменить действие")).toBeDisabled();
    expect(app.button("Повторить действие")).toBeDisabled();
    tap(app.button("Повторить действие"));
    expect(app.editor.getMarkdown()).toBe("Server\n");
  },
);

it("omits history controls in readonly and full desktop editors, and restores live availability on unlock", async () => {
  const app = await create("Text");
  app.view.dispatch(app.view.state.tr.insertText("!", 5));
  app.editor.setReadonly(true);
  expect(within(app.root).queryByRole("button", { name: "Отменить действие" })).toBeNull();
  expect(within(app.root).queryByRole("button", { name: "Повторить действие" })).toBeNull();
  app.editor.setReadonly(false);
  expect(app.button("Отменить действие")).toBeEnabled();
  const guest = await create("Text", { viewOnly: true });
  const desktop = await create("Text", { experience: "desktop" });
  for (const { root } of [guest, desktop]) {
    expect(root.querySelector(".milkdown-top-bar")).toBeNull();
  }
});

it("shares the complete canonical command model with slash and dismisses without transactions", async () => {
  const app = await create("First\n\nLast");
  app.view.dispatch(app.view.state.tr.setSelection(TextSelection.create(app.view.state.doc, 3, 10)));
  const before = app.view.state;
  const menu = await app.open();
  expect(app.button("Добавить блок")).toHaveAttribute("aria-expanded", "true");
  const expected = app.editor.editor.action((ctx) =>
    getGroups("", undefined, ctx).groups.flatMap((group) => group.items.map((item) => item.label)),
  );
  expect(
    Array.from(menu.querySelectorAll('[role="menuitem"], [role="menuitemradio"]')).map((item) => item.textContent),
  ).toEqual(expected);
  expect(app.view.state).toBe(before);
  expect(app.view.hasFocus()).toBe(true);
  fireEvent.keyDown(window, { key: "Escape" });
  await waitFor(() => expect(menu).not.toBeInTheDocument());
  expect(app.button("Добавить блок")).toHaveAttribute("aria-expanded", "false");
  expect(app.view.state).toBe(before);
  await app.open();
  fireEvent.pointerDown(document.body);
  await waitFor(() => expect(screen.queryByRole("menu", { name: "Добавить блок" })).toBeNull());
  expect(app.view.state).toBe(before);
});

it.each([
  "Таблица",
  "Маркированный список",
  "Нумерованный список",
  "Список задач",
  "Разделитель",
  "Блок кода",
  "Цитата",
  "Врезка",
])("inserts %s after a selected range, preserving content and one-step history", async (name) => {
  const app = await create("First\n\nLast\n\nAfter");
  app.view.dispatch(app.view.state.tr.setSelection(TextSelection.create(app.view.state.doc, 3, 11)));
  const before = app.view.state;
  await app.choose(name);
  expect(app.view.state.doc.child(0).textContent).toBe("First");
  expect(app.view.state.doc.child(1).textContent).toBe("Last");
  expect(app.view.state.doc.lastChild?.textContent).toBe("After");
  expect(app.view.state.doc.childCount).toBe(4);
  const after = app.view.state;
  expect(undoDepth(after)).toBe(undoDepth(before) + 1);
  expect(undo(after, app.view.dispatch)).toBe(true);
  expect(app.view.state.doc.eq(before.doc)).toBe(true);
  expect(app.view.state.selection.eq(before.selection)).toBe(true);
  expect(redo(app.view.state, app.view.dispatch)).toBe(true);
  expect(app.view.state.doc.eq(after.doc)).toBe(true);
  const markdown = app.editor.getMarkdown();
  const restored = await create(markdown);
  expect(restored.editor.getMarkdown()).toBe(markdown);
});

it.each([0, 1, 2])("reuses a standalone empty paragraph at index %s", async (index) => {
  const app = await create("Before\n\nAfter");
  const position =
    index === 0 ? 0 : index === 1 ? app.view.state.doc.firstChild!.nodeSize : app.view.state.doc.content.size;
  const tr = app.view.state.tr.insert(position, app.view.state.schema.nodes.paragraph!.create());
  tr.setSelection(TextSelection.create(tr.doc, position + 1));
  app.view.dispatch(tr);
  const count = app.view.state.doc.childCount;
  await app.choose("Таблица");
  // The existing table command owns its trailing editable paragraph at EOF.
  expect(app.view.state.doc.childCount).toBe(index === 2 ? count + 1 : count);
  expect(app.view.state.doc.child(index).type.name).toBe("table");
});

it("inserts after the outer list at a nested caret and after a node selection", async () => {
  const app = await create("* Parent\n  * Child\n\nAfter");
  let child = 0;
  app.view.state.doc.descendants((node, pos) => {
    if (node.isTextblock && node.textContent === "Child") child = pos + 2;
  });
  app.view.dispatch(app.view.state.tr.setSelection(TextSelection.create(app.view.state.doc, child)));
  const list = app.view.state.doc.firstChild!;
  await app.choose("Таблица");
  expect(app.view.state.doc.firstChild?.eq(list)).toBe(true);
  expect(app.view.state.doc.child(1).type.name).toBe("table");
  app.view.dispatch(app.view.state.tr.setSelection(NodeSelection.create(app.view.state.doc, list.nodeSize)));
  await app.choose("Разделитель");
  expect(app.view.state.doc.child(2).type.name).toBe("hr");
});

it.each([false, true])(
  "does not include the next paragraph when a range ends at its start (reverse=%s)",
  async (reverse) => {
    const app = await create("First\n\nLast\n\nAfter");
    const from = 2;
    const to = app.view.state.doc.child(0).nodeSize + app.view.state.doc.child(1).nodeSize + 1;
    app.view.dispatch(
      app.view.state.tr.setSelection(
        TextSelection.create(app.view.state.doc, reverse ? to : from, reverse ? from : to),
      ),
    );
    await app.choose("Разделитель");
    expect(app.view.state.doc.child(2).type.name).toBe("hr");
    expect(app.view.state.doc.lastChild?.textContent).toBe("After");
  },
);

it("inserts from a table cell after the table without modifying the cell", async () => {
  const app = await create("| A | B |\n| --- | --- |\n| C | D |\n\nAfter");
  const table = app.view.state.doc.firstChild!;
  app.view.dispatch(app.view.state.tr.setSelection(TextSelection.create(app.view.state.doc, 4)));
  await app.choose("Разделитель");
  expect(app.view.state.doc.firstChild?.eq(table)).toBe(true);
  expect(app.view.state.doc.child(1).type.name).toBe("hr");
});

it.each(["> Quote", "* Item", "| A | B |\n| --- | --- |\n| C | D |"])(
  "does not include a container when a range ends at its first text position: %s",
  async (container) => {
    const app = await create(`First\n\n${container}`);
    const owner = app.view.state.doc.child(1);
    let to = 0;
    app.view.state.doc.descendants((node, pos) => {
      if (!to && node.isTextblock && ["Quote", "Item", "A"].includes(node.textContent)) to = pos + 1;
    });
    app.view.dispatch(app.view.state.tr.setSelection(TextSelection.create(app.view.state.doc, 2, to)));
    await app.choose("Разделитель");
    expect(app.view.state.doc.child(1).type.name).toBe("hr");
    expect(app.view.state.doc.child(2).eq(owner)).toBe(true);
  },
);

it("formats the captured text selection with inline code without inserting a block", async () => {
  const app = await create("First last");
  app.view.dispatch(app.view.state.tr.setSelection(TextSelection.create(app.view.state.doc, 1, 6)));
  const selection = app.view.state.selection;
  const menu = await app.open();
  app.view.dispatch(app.view.state.tr.setSelection(TextSelection.atEnd(app.view.state.doc)));
  fireEvent.click(within(menu).getByRole("menuitem", { name: "Строчный код" }));
  expect(app.editor.getMarkdown().trim()).toBe("`First` last");
  expect(app.view.state.selection.eq(selection)).toBe(true);
  expect(app.view.state.doc.childCount).toBe(1);
});

it("keeps a link active at its end until the compact link toggle exits it", async () => {
  const app = await create("[Link](https://example.com)");
  app.view.dispatch(app.view.state.tr.setSelection(TextSelection.atEnd(app.view.state.doc)));
  const link = app.button("Ссылка");
  expect(link).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(link);
  app.view.dispatch(app.view.state.tr.insertText(" outside"));
  expect(app.editor.getMarkdown()).toBe("[Link](https://example.com) outside\n");
  expect(link).toHaveAttribute("aria-pressed", "false");
});

it("uses the same inline-code action from slash and keeps caret typing available", async () => {
  // MenuView schedules its first debounced update during construction. Keep it
  // and the slash transaction on one clock, then flush the separate React root.
  vi.useFakeTimers();
  const app = await create("");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    await act(async () => {
      app.view.dispatch(app.view.state.tr.insertText("/строч"));
      await vi.advanceTimersByTimeAsync(20);
    });
  } finally {
    vi.useRealTimers();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  }
  expect(app.view.hasFocus()).toBe(true);
  const menu = screen.getByRole("menu", { name: "Добавить блок" });
  fireEvent.click(within(menu).getByRole("menuitem", { name: "Строчный код" }));
  expect(app.editor.getMarkdown().trim()).toBe("");
  app.view.dispatch(app.view.state.tr.insertText("code"));
  expect(app.editor.getMarkdown().trim()).toBe("`code`");
  expect(app.view.state.doc.childCount).toBe(1);
});

it("keeps configured headings unavailable in the compact selector", async () => {
  const app = await create("Text", { preset: "blog" });
  fireEvent.click(app.button("Тип блока"));
  const menu = await screen.findByRole("menu", { name: "Тип блока" });
  expect(within(menu).queryByRole("menuitemradio", { name: "Заголовок 1" })).toBeNull();
  expect(within(menu).queryByRole("menuitemradio", { name: "Список задач" })).toBeNull();
  expect(
    within(menu)
      .getAllByRole("menuitemradio")
      .map((option) => option.textContent),
  ).toEqual([
    "Обычный текст",
    "Заголовок 2",
    "Заголовок 3",
    "Цитата",
    "Врезка",
    "Маркированный список",
    "Нумерованный список",
  ]);
});

it("checks live image entitlement before preparing an insertion or changing selection", async () => {
  let allowed = true;
  const required = vi.fn();
  const app = await create("Preserved text", {
    images: {
      enabled: true,
      canCreate: () => allowed,
      onEntitlementRequired: required,
      upload: vi.fn(async () => null),
    },
  });
  app.view.dispatch(app.view.state.tr.setSelection(TextSelection.create(app.view.state.doc, 2, 7)));
  const before = app.view.state;
  const menu = await app.open();
  allowed = false;
  fireEvent.click(within(menu).getByRole("menuitem", { name: "Изображение" }));
  expect(required).toHaveBeenCalledOnce();
  expect(app.view.state).toBe(before);
  expect(app.view.state.doc.childCount).toBe(1);
});

it("invalidates a captured insertion target when the document changes", async () => {
  const app = await create("Text");
  await app.open();
  // This transaction renders a separate React root. Flush its pending commit
  // before checking the DOM, including under concurrent full-suite load.
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    await act(async () => {
      app.view.dispatch(app.view.state.tr.insertText("Changed"));
    });
  } finally {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  }
  await waitFor(() => expect(screen.queryByRole("menu", { name: "Добавить блок" })).toBeNull());
  app.editor.editor.action((ctx) => ctx.get(menuAPI.key).hide());
});

it("preserves multi-block selection through touch formatting and a block-type transform", async () => {
  const app = await create("First\n\nLast");
  app.view.dispatch(app.view.state.tr.setSelection(TextSelection.create(app.view.state.doc, 2, 11)));
  const selection = app.view.state.selection;
  const tap = (button: HTMLElement) => {
    for (const phase of ["pointerdown", "pointerup"])
      button.dispatchEvent(
        new PointerEvent(phase, {
          bubbles: true,
          cancelable: true,
          button: 0,
          pointerId: 1,
          pointerType: "touch",
          isPrimary: true,
        }),
      );
    fireEvent.click(button, { detail: 1 });
  };
  tap(app.button("Жирный"));
  expect(app.view.state.selection.eq(selection)).toBe(true);
  expect(app.view.hasFocus()).toBe(true);
  expect(app.editor.getMarkdown()).toContain("**irst**");
  tap(app.button("Тип блока"));
  const option = await screen.findByRole("menuitemradio", { name: "Заголовок 2" });
  tap(option);
  expect(app.view.state.doc.content.content.map((node) => node.type.name)).toEqual(["heading", "heading"]);
  expect(app.view.state.selection.eq(selection)).toBe(true);
  expect(app.button("Тип блока")).toHaveAttribute("title", "Тип блока: Заголовок 2");
});
