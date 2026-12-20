import { setLanguage } from "@/i18n";
import { editorViewCtx, parserCtx, serializerCtx } from "@milkdown/kit/core";
import { DOMParser, DOMSerializer } from "@milkdown/kit/prose/model";
import { CellSelection } from "@milkdown/kit/prose/tables";
import { TextSelection } from "@milkdown/kit/prose/state";
import { beforeEach, afterEach, describe, expect, it } from "vitest";
import { fireEvent, waitFor } from "@testing-library/dom";
import { undo, redo } from "@milkdown/kit/prose/history";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { prepareMarkdownForMilkdown } from "@/lib/editor/markdown-compat";
import { KakDelaEditorBuilder } from "../../core";
import { KakDelaTableNodeView } from "./view";
import { remarkTableBreaks } from "./remark-table-breaks";
import { table } from "./index";

// Preserve the language of the original KakDela UI assertions.
beforeEach(() => setLanguage("ru"));
afterEach(() => setLanguage("en"));

const editors: KakDelaEditorBuilder[] = [];
afterEach(async () => {
  await Promise.all(editors.splice(0).map((editor) => editor.destroy()));
  document.body.replaceChildren();
});

async function create(
  markdown = "| Header words | B |\n| :--- | :--- |\n| Several ordinary words | C |",
  withView = false,
) {
  const root = document.body.appendChild(document.createElement("div"));
  const editor = new KakDelaEditorBuilder({ root, defaultValue: prepareMarkdownForMilkdown(markdown) });
  if (withView) editor.addFeature(table);
  editors.push(editor);
  await editor.create();
  return editor;
}

describe("table text editing", () => {
  it.each(["строку", "столбец"])("selecting %s keeps insertion commands hidden until explicit intent", async (axis) => {
    const editor = await create(undefined, true);
    const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
    view.setProps({ handleScrollToSelection: () => true });
    let position = 0;
    view.state.doc.descendants((node, pos) => {
      if (node.text === "C") position = pos;
    });
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, position)));
    view.focus();
    fireEvent.keyDown(view.dom, { key: "Escape" });
    const grip = view.dom.querySelector<HTMLButtonElement>(`[aria-label="Выбрать ${axis}"]`)!;
    fireEvent.click(grip, { detail: 0 });
    const name = axis === "строку" ? "Добавить строку ниже" : "Добавить столбец справа";
    const insert = view.dom.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!;
    expect(insert).toHaveAttribute("hidden");
    const disclosure = view.dom.querySelector<HTMLButtonElement>(
      `[aria-label="Вставка ${axis === "строку" ? "строк" : "столбцов"}"]`,
    )!;
    expect(disclosure).not.toBeNull();
    const before = view.state.doc;
    fireEvent.click(disclosure, { detail: 0 });
    expect(insert).not.toHaveAttribute("hidden");
    expect(view.state.doc.eq(before)).toBe(true);
    const otherGrip = view.dom.querySelector<HTMLButtonElement>(
      `[aria-label="Выбрать ${axis === "строку" ? "столбец" : "строку"}"]`,
    )!;
    fireEvent.click(otherGrip, { detail: 0 });
    for (const button of view.dom.querySelectorAll<HTMLButtonElement>(".table-insert-action"))
      expect(button).toHaveAttribute("hidden");
    fireEvent.click(grip, { detail: 0 });
    fireEvent.click(disclosure, { detail: 0 });
    fireEvent.click(insert, { detail: 0 });
    expect(
      axis === "строку" ? view.state.doc.firstChild!.childCount : view.state.doc.firstChild!.firstChild!.childCount,
    ).toBe(3);
    undo(view.state, view.dispatch);
    expect(view.state.doc.eq(before)).toBe(true);
  });
  it("header-row keyboard activation focuses its visible insert action", async () => {
    const editor = await create(undefined, true);
    const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
    view.setProps({ handleScrollToSelection: () => true });
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
    view.focus();
    fireEvent.keyDown(view.dom, { key: "Escape" });
    const grip = view.dom.querySelector<HTMLButtonElement>('[aria-label="Выбрать строку"]')!;
    grip.focus();
    fireEvent.click(grip, { detail: 0 });
    const insert = view.dom.querySelector<HTMLButtonElement>('[aria-label="Добавить строку ниже"]')!;
    const disclosure = view.dom.querySelector<HTMLButtonElement>('[aria-label="Вставка строк"]')!;
    expect(disclosure).toHaveFocus();
    expect(insert).toHaveAttribute("hidden");
    fireEvent.click(disclosure, { detail: 0 });
    expect(insert).toHaveFocus();
    expect(view.dom.querySelector('[aria-label="Удалить строку"]')).toHaveAttribute("hidden");
    fireEvent.click(insert, { detail: 0 });
    expect(view.state.doc.firstChild!.childCount).toBe(3);
    undo(view.state, view.dispatch);
    expect(view.state.doc.firstChild!.childCount).toBe(2);
  });
  it.each(["copy", "cut"])(
    "%s emits cell text payload before paste into another editor and retains table history",
    async (type) => {
      const editor = await create("| A | B |\n| --- | --- |\n| **Таблица** | C |");
      const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
      view.setProps({ handleScrollToSelection: () => true });
      let position = 0;
      view.state.doc.descendants((node, pos) => {
        if (node.text === "Таблица") position = pos;
      });
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, position, position + 7)));
      const before = view.state.doc;
      const values = new Map<string, string>();
      const data = {
        getData: (name: string) => values.get(name) ?? "",
        setData: (name: string, value: string) => values.set(name, value),
        clearData: () => values.clear(),
        files: [],
        items: [],
      };
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: data });
      view.dom.dispatchEvent(event);
      expect(data.getData("text/plain")).toBe("Таблица");
      expect(data.getData("text/html")).not.toMatch(/table|tbody|<tr|<td/);
      expect(data.getData("text/html")).toContain("<strong>");
      if (type === "cut") {
        expect(view.state.doc.textContent).not.toContain("Таблица");
        expect(view.state.doc.firstChild!.type.name).toBe("table");
        undo(view.state, view.dispatch);
        expect(view.state.doc.eq(before)).toBe(true);
        redo(view.state, view.dispatch);
        expect(view.state.doc.textContent).not.toContain("Таблица");
      } else expect(view.state.doc.eq(before)).toBe(true);
      const target = await create("Destination");
      const targetView = target.editor.action((ctx) => ctx.get(editorViewCtx));
      targetView.dispatch(targetView.state.tr.setSelection(TextSelection.create(targetView.state.doc, 12)));
      const paste = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(paste, "clipboardData", { value: data });
      targetView.dom.dispatchEvent(paste);
      expect(targetView.state.doc.textContent).toBe("DestinationТаблица");
      expect(targetView.dom.querySelector("table")).toBeNull();
      expect(targetView.dom.querySelector("strong")?.textContent).toBe("Таблица");
    },
  );

  it("header and empty-cell triple clicks retain text semantics without structural deletion", async () => {
    const editor = await create("| Header | B |\n| --- | --- |\n| | C |");
    const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
    const before = view.state.doc;
    for (const text of ["Header", ""]) {
      let position = 0;
      view.state.doc.descendants((node, pos) => {
        if (!position && node.type.name === "paragraph" && node.textContent === text) position = pos + 1;
      });
      view.someProp("handleTripleClick", (handler) => handler(view, position, new MouseEvent("click", { detail: 3 })));
      expect(view.state.selection).toBeInstanceOf(TextSelection);
      if (text) {
        const payload = view.serializeForClipboard(view.state.selection.content());
        expect(payload.text).toBe(text);
        expect(payload.dom.querySelector("table")).toBeNull();
      } else {
        const values = new Map<string, string>();
        const event = new Event("copy", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "clipboardData", {
          value: { setData: (name: string, value: string) => values.set(name, value), clearData: () => values.clear() },
        });
        view.dom.dispatchEvent(event);
        expect(values.size).toBe(0);
      }
      expect(view.state.doc.eq(before)).toBe(true);
    }
  });
  it.each([false, true])(
    "copies mixed inline cell content without table or Markdown wrappers (reverse=%s)",
    async (reverse) => {
      const editor = await create(
        "| A | B |\n| --- | --- |\n| **Жирный** *курсив* ~~нет~~ ==цвет== [ссылка](https://example.com) `код` 👋<br>строка | C |",
      );
      const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
      let start = 0;
      let end = 0;
      view.state.doc.descendants((node, pos) => {
        if (node.type.name === "paragraph" && node.textContent.startsWith("Жирный")) {
          start = pos + 1;
          end = pos + node.nodeSize - 1;
        }
      });
      view.dispatch(
        view.state.tr.setSelection(TextSelection.create(view.state.doc, reverse ? end : start, reverse ? start : end)),
      );
      const data = view.serializeForClipboard(view.state.selection.content());
      expect(data.text).toBe("Жирный курсив нет цвет ссылка код 👋\nстрока");
      expect(data.dom.querySelector("table, tbody, tr, td, th")).toBeNull();
      for (const tag of ["strong", "em", "del", "mark", "a", "code", "br"])
        expect(data.dom.querySelector(tag)).not.toBeNull();
      expect(data.dom.querySelector("a")?.getAttribute("href")).toBe("https://example.com");
    },
  );
  it("does not reveal insertion tools on mouse focus, typing keyup, or structural selection", async () => {
    const editor = await create(undefined, true);
    const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
    view.setProps({ handleScrollToSelection: () => true });
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
    view.focus();
    fireEvent.keyUp(view.dom, { key: "a" });
    view.dispatch(view.state.tr.setSelection(CellSelection.rowSelection(view.state.doc.resolve(2))));
    await new Promise((resolve) => setTimeout(resolve, 30));
    for (const line of view.dom.querySelectorAll<HTMLElement>(".line-handle")) expect(line.dataset.show).toBe("false");
  });

  it("triple-click copies cell content as text and inline HTML, while explicit cells stay structured", async () => {
    const editor = await create("| A | B |\n| --- | --- |\n| **Таблица** | C |", true);
    const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
    view.setProps({ handleScrollToSelection: () => true });
    let position = 0;
    view.state.doc.descendants((node, pos) => {
      if (node.text === "Таблица") position = pos;
    });
    view.someProp("handleTripleClick", (handler) => handler(view, position, new MouseEvent("click", { detail: 3 })));
    const payload = view.serializeForClipboard(view.state.selection.content());
    expect(payload.text).toContain("Таблица");
    expect(payload.dom.querySelector("strong")?.textContent).toBe("Таблица");
    expect(payload.dom.querySelector("table, tr, th, td")).toBeNull();
    expect(view.state.selection).toBeInstanceOf(TextSelection);
    view.dispatch(view.state.tr.setSelection(CellSelection.create(view.state.doc, position - 2)));
    expect(view.serializeForClipboard(view.state.selection.content()).dom.querySelector("table")).not.toBeNull();
  });
  it("ED-07 Escape from table actions returns editor focus without a keyup bounce", async () => {
    const editor = await create(undefined, true);
    const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
    view.setProps({ handleScrollToSelection: () => true });
    view.focus();
    view.dispatch(view.state.tr.setSelection(CellSelection.colSelection(view.state.doc.resolve(2))));
    const grip = view.dom.querySelector<HTMLButtonElement>('[aria-label="Выбрать столбец"]')!;
    fireEvent.click(grip, { detail: 0 });
    const action = view.dom.querySelector<HTMLButtonElement>('[aria-label="Выровнять по левому краю"]')!;
    expect(action).toHaveFocus();
    fireEvent.keyDown(action, { key: "Escape" });
    fireEvent.keyUp(view.dom, { key: "Escape" });
    expect(view.hasFocus()).toBe(true);
    expect(view.state.selection).toBeInstanceOf(CellSelection);
  });
  it("ED-07 preserves native mouse-down on drag grips while protecting action-button selection", async () => {
    const editor = await create(undefined, true);
    const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
    const grip = await waitFor(() => view.dom.querySelector<HTMLButtonElement>('[aria-label="Выбрать столбец"]')!);
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
    grip.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(false);
    const action = view.dom.querySelector<HTMLButtonElement>('[aria-label="Удалить столбец"]')!;
    const actionDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
    action.dispatchEvent(actionDown);
    expect(actionDown.defaultPrevented).toBe(true);
  });
  it.each(["swipe", "cancel", "readonly"])(
    "ED-07 %s does not expose touch commands or cancel native events",
    async (scenario) => {
      const editor = await create("Before\n\n| A | B |\n| --- | --- |\n| C | D |", true);
      const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
      if (scenario === "readonly") editor.setReadonly(true);
      const before = view.state.doc;
      const cell = view.dom.querySelectorAll("td")[1]!;
      const point = { pointerType: "touch", pointerId: 7, clientX: 12, clientY: 12 };
      expect(fireEvent.pointerDown(cell, point)).toBe(true);
      if (scenario === "swipe") expect(fireEvent.pointerMove(cell, { ...point, clientY: 80 })).toBe(true);
      if (scenario === "cancel") fireEvent.pointerCancel(cell, point);
      expect(fireEvent.pointerUp(cell, point)).toBe(true);
      expect(view.dom.querySelector<HTMLElement>('[data-role="col-drag-handle"]')!.dataset.show).toBe("false");
      expect(view.state.doc.eq(before)).toBe(true);
    },
  );

  it("ED-07 a completed touch tap reveals tools for the tapped cell without hover", async () => {
    const editor = await create("Before\n\n| A | B |\n| --- | --- |\n| C | D |", true);
    const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
    view.setProps({ handleScrollToSelection: () => true });
    const cell = view.dom.querySelectorAll("td")[1]!;
    fireEvent.pointerDown(cell, { pointerType: "touch", pointerId: 7, clientX: 12, clientY: 12 });
    fireEvent.pointerUp(cell, { pointerType: "touch", pointerId: 7, clientX: 12, clientY: 12 });
    const handle = await waitFor(() => {
      const element = view.dom.querySelector<HTMLElement>('[data-role="col-drag-handle"]')!;
      expect(element.dataset.show).toBe("true");
      return element;
    });
    fireEvent.click(handle.querySelector("button")!);
    expect((view.state.selection as CellSelection).$anchorCell.index()).toBe(1);
  });
  it("ED-07 reveals tools for the keyboard's current cell and adds at that cell", async () => {
    const editor = await create(undefined, true);
    const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
    view.setProps({ handleScrollToSelection: () => true });
    let position = 0;
    view.state.doc.descendants((node, pos) => {
      if (node.text === "C") position = pos;
    });
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, position)));
    view.focus();
    await waitFor(() => expect(view.dom.querySelector('[aria-label="Выбрать столбец"]')).not.toBeNull());
    fireEvent.keyDown(view.dom, { key: "Escape" });
    expect(view.dom.querySelector('[aria-label="Выбрать столбец"]')).toHaveFocus();
    fireEvent.click(view.dom.querySelector('[aria-label="Выбрать столбец"]')!);
    expect((view.state.selection as CellSelection).$anchorCell.index()).toBe(1);
    fireEvent.click(view.dom.querySelector('[aria-label="Вставка столбцов"]')!);
    fireEvent.click(view.dom.querySelector('[aria-label="Добавить столбец справа"]')!);
    expect(view.state.doc.firstChild!.firstChild!.childCount).toBe(3);
  });

  it.each(["left", "center", "right"])(
    "ED-07 %s alignment is a single semantic click with history",
    async (direction) => {
      const editor = await create(undefined, true);
      const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
      view.setProps({ handleScrollToSelection: () => true });
      view.dispatch(view.state.tr.setSelection(CellSelection.colSelection(view.state.doc.resolve(2))));
      const names = {
        left: "Выровнять по левому краю",
        center: "Выровнять по центру",
        right: "Выровнять по правому краю",
      };
      const button = await waitFor(
        () => view.dom.querySelector<HTMLButtonElement>(`[aria-label="${names[direction as keyof typeof names]}"]`)!,
      );
      const before = view.state.doc;
      fireEvent.pointerDown(button);
      expect(view.state.doc.eq(before)).toBe(true);
      fireEvent.click(button);
      expect(view.state.doc.firstChild!.firstChild!.firstChild!.attrs.alignment).toBe(direction);
    },
  );

  it("ED-07 semantic activation deletes once and restores the table through history", async () => {
    const editor = await create(undefined, true);
    const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
    view.setProps({ handleScrollToSelection: () => true });
    const before = view.state.doc;
    view.dispatch(view.state.tr.setSelection(CellSelection.colSelection(view.state.doc.resolve(2))));
    const button = await waitFor(() => {
      const element = view.dom.querySelector<HTMLButtonElement>('[aria-label="Удалить столбец"]');
      expect(element).not.toBeNull();
      return element!;
    });
    fireEvent.click(button, { detail: 0 });
    expect(view.state.doc.firstChild!.firstChild!.childCount).toBe(1);
    undo(view.state, view.dispatch);
    expect(view.state.doc.eq(before)).toBe(true);
    redo(view.state, view.dispatch);
    expect(view.state.doc.firstChild!.firstChild!.childCount).toBe(1);
  });
  it("keeps the content DOM attached through decoration-only selection changes", async () => {
    const editor = await create(undefined, true);
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      const cell = view.dom.querySelector("th");
      expect(cell).not.toBeNull();
      view.dispatch(view.state.tr.setSelection(CellSelection.create(view.state.doc, 2)));
      expect(view.dom.querySelector("th")).toBe(cell);
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 5)));
      expect(view.dom.querySelector("th")).toBe(cell);
      expect(cell?.isConnected).toBe(true);
    });
  });
  it("interprets only attribute-free table br, keeping code, escapes and other HTML literal", () => {
    const processor = unified().use(remarkParse).use(remarkGfm).use(remarkTableBreaks);
    const source = "Outside<br>text\n\n| Header |\n| --- |\n| a<br>b<BR/>c<br onclick='bad'>d `<br>` \\<br> |";
    const tree = processor.runSync(processor.parse(source));
    const serialized = JSON.stringify(tree);
    expect(serialized.match(/\"type\":\"break\"/g)).toHaveLength(2);
    expect(serialized).toContain("br onclick='bad'");
    expect(serialized).toContain('"type":"inlineCode"');
    expect(serialized).toContain('"type":"html","value":"<br>"');
  });
  it.each(["Enter", "Shift+Enter"])(
    "%s inserts repeatable in-cell breaks with Markdown and HTML clipboard round-trip",
    async (key) => {
      const editor = await create();
      editor.editor.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        for (const text of ["Header words", "Several ordinary words"]) {
          let start = 0;
          view.state.doc.descendants((node, pos) => {
            if (node.text === text) start = pos;
          });
          view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, start + 7)));
          for (let i = 0; i < 2; i++) {
            const event = new KeyboardEvent("keydown", { key: "Enter", shiftKey: key.startsWith("Shift") });
            expect(view.someProp("handleKeyDown", (handler) => handler(view, event))).toBe(true);
            expect(view.state.selection.$from.node(-1).type.name).toMatch(/^table_(header|cell)$/);
          }
        }
        const doc = view.state.doc;
        const markdown = ctx.get(serializerCtx)(doc);
        expect(markdown).toContain("Header <br><br>words");
        expect(markdown).toContain("Several<br><br> ordinary words");
        expect(markdown.split("\n").filter((line) => line.startsWith("|")).length).toBe(3);
        expect(markdown).not.toContain("<table");
        expect(ctx.get(parserCtx)(prepareMarkdownForMilkdown(markdown)).eq(doc)).toBe(true);
        const fragment = DOMSerializer.fromSchema(view.state.schema).serializeFragment(doc.content);
        const wrapper = document.createElement("div");
        wrapper.append(fragment);
        expect(DOMParser.fromSchema(view.state.schema).parse(wrapper, { preserveWhitespace: true }).toJSON()).toEqual(
          doc.toJSON(),
        );
      });
    },
  );

  it("moves Home and End to hard-break line boundaries inside a cell", async () => {
    const editor = await create("| Header |\n| --- |\n| Alpha<br>Beta gamma |");
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      let betaStart = 0;
      view.state.doc.descendants((node, position) => {
        if (node.text === "Beta gamma") betaStart = position;
      });
      expect(betaStart).toBeGreaterThan(0);

      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, betaStart + 4)));
      expect(
        view.someProp("handleKeyDown", (handler) => handler(view, new KeyboardEvent("keydown", { key: "Home" }))),
      ).toBe(true);
      expect(view.state.selection.from).toBe(betaStart);

      expect(
        view.someProp("handleKeyDown", (handler) => handler(view, new KeyboardEvent("keydown", { key: "End" }))),
      ).toBe(true);
      expect(view.state.selection.from).toBe(betaStart + "Beta gamma".length);
    });
  });

  it("preserves formatted breaks, escaped/code br, empty cells and unrelated Markdown", async () => {
    const source =
      "Before **bold**\n\n| A<br>B | Empty |\n| --- | --- |\n| **one**<br>*two*<br>[link](https://example.com)<br>`<br>` | |\n\nAfter\\\nbreak";
    const editor = await create(source);
    const markdown = editor.getMarkdown();
    expect(markdown).toContain("Before **bold**");
    expect(markdown).toContain("After\\\nbreak");
    expect(markdown).toContain("**one**<br>*two*<br>[link](https://example.com)<br>`<br>`");
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      expect(ctx.get(parserCtx)(prepareMarkdownForMilkdown(markdown)).eq(view.state.doc)).toBe(true);
      expect(view.state.doc.child(1).lastChild?.lastChild?.textContent).toBe("");
    });
  });

  it.each(["", "text", "**bold**", "`code`"])(
    "retains a trailing break, including empty/formatted cells: %s",
    async (content) => {
      const editor = await create(`| Header |\n| --- |\n| ${content} |`);
      editor.editor.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        let end = 0;
        view.state.doc.descendants((node, position) => {
          if (node.type.name === "paragraph") end = position + 1 + node.content.size;
        });
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end)));
        expect(
          view.someProp("handleKeyDown", (handler) => handler(view, new KeyboardEvent("keydown", { key: "Enter" }))),
        ).toBe(true);
        const markdown = ctx.get(serializerCtx)(view.state.doc);
        expect(markdown).toContain("<br>");
        expect(ctx.get(parserCtx)(prepareMarkdownForMilkdown(markdown)).eq(view.state.doc)).toBe(true);
      });
    },
  );

  it("leaves CellSelection deletion and Tab to upstream", async () => {
    const editor = await create();
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
      expect(
        view.someProp("handleKeyDown", (handler) => handler(view, new KeyboardEvent("keydown", { key: "Tab" }))),
      ).toBe(true);
      expect(view.state.selection.$from.parent.textContent).toBe("B");
      expect(
        view.someProp("handleKeyDown", (handler) =>
          handler(view, new KeyboardEvent("keydown", { key: "Tab", shiftKey: true })),
        ),
      ).toBe(true);
      expect(view.state.selection.$from.parent.textContent).toBe("Header words");
      view.dispatch(view.state.tr.setSelection(CellSelection.create(view.state.doc, 2)));
      expect(
        view.someProp("handleKeyDown", (handler) => handler(view, new KeyboardEvent("keydown", { key: "Delete" }))),
      ).toBe(true);
      expect(view.state.doc.firstChild?.firstChild?.firstChild?.textContent).toBe("");
    });
  });

  it("exits explicitly with Mod-Enter without dropping table text", async () => {
    const editor = await create();
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      let lastText = 0;
      view.state.doc.descendants((node, position) => {
        if (node.isText) lastText = position;
      });
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, lastText)));
      const event = new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true });
      expect(view.someProp("handleKeyDown", (handler) => handler(view, event))).toBe(true);
      expect(view.state.selection.$from.depth).toBe(1);
      expect(view.state.doc.textContent).toContain("Several ordinary words");
    });
  });

  it("NodeView doesn't consume mouse/touch events in editable content", () => {
    const contentDOM = document.createElement("tbody");
    contentDOM.innerHTML = "<tr><td><p>Some <strong>bold</strong> text</p></td><th>Header</th></tr>";
    for (const type of ["mousedown", "pointerdown"]) {
      for (const target of contentDOM.querySelectorAll("td, th, p, strong")) {
        const event = new Event(type);
        Object.defineProperty(event, "target", { value: target });
        expect(
          KakDelaTableNodeView.prototype.stopEvent.call({ contentDOM } as unknown as KakDelaTableNodeView, event),
        ).toBe(false);
      }
    }
  });
});
