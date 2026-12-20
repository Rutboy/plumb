import { editorViewCtx } from "@milkdown/kit/core";
import { NodeSelection, TextSelection } from "@milkdown/kit/prose/state";
import { $prose } from "@milkdown/kit/utils";
import { afterEach, expect, it, vi } from "vitest";
import { KakDelaEditorBuilder } from "../../core";
import { nativeBoundarySelection } from "./keyboard-selection";

let editor: KakDelaEditorBuilder;
let root: HTMLElement;
afterEach(async () => {
  Reflect.deleteProperty(document.getSelection()!, "modify");
  vi.useRealTimers();
  vi.restoreAllMocks();
  await editor?.destroy();
  root?.remove();
});

async function createEditor(markdown: string) {
  root = document.createElement("div");
  document.body.append(root);
  editor = new KakDelaEditorBuilder({ root, defaultValue: markdown });
  editor.editor.use($prose(() => nativeBoundarySelection));
  await editor.create();
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  view.setProps({ handleScrollToSelection: () => true });
  return view;
}

it.each([false, true])(
  "ED-34 preserves the anchor while extending and shrinking across consecutive atoms (reverse=%s)",
  async (reverse) => {
    const view = await createEditor("LEFT\n\n---\n\n---\n\nRIGHT");
    const leftEnd = 5;
    const rightStart = view.state.doc.content.size - 6;
    const anchor = reverse ? rightStart + 2 : leftEnd - 2;
    const edge = reverse ? rightStart : leftEnd;
    const target = reverse ? leftEnd : rightStart;
    view.focus();
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, anchor, edge)));
    const press = (key: string, shiftKey = true) =>
      view.someProp("handleKeyDown", (fn) => fn(view, new KeyboardEvent("keydown", { key, shiftKey })));
    expect(press(reverse ? "ArrowLeft" : "ArrowRight")).toBe(true);
    expect(view.state.selection.anchor).toBe(anchor);
    expect(view.state.selection.head).toBe(target);
    expect(view.state.selection.content().content.toString()).toContain("hr, hr");
    expect(press(reverse ? "ArrowRight" : "ArrowLeft")).toBe(true);
    expect(view.state.selection.anchor).toBe(anchor);
    expect(view.state.selection.head).toBe(edge);
    expect(press(reverse ? "ArrowLeft" : "ArrowRight", false)).not.toBe(true);
  },
);

it.each(["LEFT\n\n---\n\n> RIGHT", "LEFT\n\n---\n\n- RIGHT", "> LEFT\n>\n> ---\n\nRIGHT"])(
  "ED-34 crosses atoms at container boundaries: %s",
  async (markdown) => {
    const view = await createEditor(markdown);
    let left = 0,
      right = 0;
    view.state.doc.descendants((node, pos) => {
      if (node.text === "LEFT") left = pos;
      if (node.text === "RIGHT") right = pos;
    });
    view.focus();
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, left + 2, left + 4)));
    expect(
      view.someProp("handleKeyDown", (fn) =>
        fn(view, new KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true })),
      ),
    ).toBe(true);
    expect(view.state.selection.anchor).toBe(left + 2);
    expect(view.state.selection.head).toBe(right);
  },
);

it.each(["ArrowDown", "ArrowUp"])(
  "ED-34 %s keeps the anchor when crossing an atomic boundary vertically",
  async (key) => {
    const view = await createEditor("LEFT\n\n---\n\nRIGHT");
    // jsdom cannot measure rendered lines; the browser boundary is the input
    // to our command, while the selection, document and transaction stay real.
    vi.spyOn(view, "endOfTextblock").mockReturnValue(true);
    let left = 0,
      right = 0;
    view.state.doc.descendants((node, pos) => {
      if (node.text === "LEFT") left = pos;
      if (node.text === "RIGHT") right = pos;
    });
    const reverse = key === "ArrowUp";
    const anchor = reverse ? right + 2 : left + 2;
    view.focus();
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, anchor, reverse ? right : left + 4)));
    expect(
      view.someProp("handleKeyDown", (fn) => fn(view, new KeyboardEvent("keydown", { key, shiftKey: true }))),
    ).toBe(true);
    expect(view.state.selection.anchor).toBe(anchor);
    expect(view.state.selection.head).toBe(reverse ? left + 4 : right);
    expect(view.state.selection.content().content.toString()).toContain("hr");
  },
);

it.each(["---\n\nRIGHT", "LEFT\n\n---\n\nRIGHT"])(
  "ED-34 can extend a selected atom without dropping it: %s",
  async (markdown) => {
    const view = await createEditor(markdown);
    let atom = 0,
      right = 0;
    view.state.doc.descendants((node, pos) => {
      if (node.type.name === "hr") atom = pos;
      if (node.text === "RIGHT") right = pos;
    });
    view.focus();
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, atom)));
    expect(
      view.someProp("handleKeyDown", (fn) =>
        fn(view, new KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true })),
      ),
    ).toBe(true);
    expect(view.state.selection.anchor).toBe(atom);
    expect(view.state.selection.head).toBe(right);
    expect(view.state.selection.content().content.toString()).toContain("hr");
    const selected = view.state.selection;
    view.dispatch(view.state.tr.insert(right, view.state.schema.text("new ")));
    expect(view.state.selection.anchor).toBe(atom);
    expect(view.state.selection.head).toBe(right + 4);
    expect(selected.toJSON()).toMatchObject({ anchor: atom, head: right });
  },
);

it.each(["Alpha", "- Alpha", "- [ ] Alpha", "> Alpha"])(
  "commits Home before delayed focus repair without changing Markdown: %s",
  async (markdown) => {
    const view = await createEditor(markdown);
    const initial = editor.getMarkdown();
    let start = 0;
    view.state.doc.descendants((node, pos) => {
      if (node.isText) start = pos;
    });
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, start + 3)));
    vi.useFakeTimers();
    view.focus();
    const native = document.getSelection()!;
    // jsdom has no rendered lines. The browser's lineboundary result is
    // supplied here; real wrapping and delayed events are covered in E2E.
    const modify = vi.fn(() => {
      const point = view.domAtPos(start);
      native.collapse(point.node, point.offset);
    });
    Object.defineProperty(native, "modify", { configurable: true, value: modify });
    view.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }));
    expect(modify).toHaveBeenCalledWith("move", "backward", "lineboundary");
    expect(view.state.selection.head).toBe(start);
    await vi.advanceTimersByTimeAsync(20);
    expect(view.posAtDOM(native.focusNode!, native.focusOffset)).toBe(start);
    expect(view.state.selection.head).toBe(start);
    expect(editor.getMarkdown()).toBe(initial);
  },
);

it("syncs the directional native range on navigation keyup before selectionchange", async () => {
  const view = await createEditor("Alpha\n\nBeta");
  view.focus();
  const start = view.state.doc.firstChild!.nodeSize + 1;
  const anchor = view.domAtPos(start + 3);
  const head = view.domAtPos(start + 1);
  document.getSelection()!.setBaseAndExtent(anchor.node, anchor.offset, head.node, head.offset);
  view.dom.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowLeft", bubbles: true }));
  expect(view.state.selection.anchor).toBe(start + 3);
  expect(view.state.selection.head).toBe(start + 1);
  expect(editor.getMarkdown()).toBe("Alpha\n\nBeta\n");
});

it("extends to the browser's visual End boundary without collapsing the anchor", async () => {
  const view = await createEditor("Alpha");
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2)));
  view.focus();
  const native = document.getSelection()!;
  const modify = vi.fn(() => {
    const point = view.domAtPos(6);
    native.extend(point.node, point.offset);
  });
  Object.defineProperty(native, "modify", { configurable: true, value: modify });
  view.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "End", shiftKey: true, bubbles: true, cancelable: true }));
  expect(modify).toHaveBeenCalledWith("extend", "forward", "lineboundary");
  expect(view.state.selection.anchor).toBe(2);
  expect(view.state.selection.head).toBe(6);
});

it("leaves atoms, readonly, IME and unavailable native line navigation alone", async () => {
  const view = await createEditor("---\n\nAlpha");
  view.focus();
  view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, 0)));
  const home = (isComposing = false) =>
    nativeBoundarySelection.props.handleKeyDown!.call(
      nativeBoundarySelection,
      view,
      new KeyboardEvent("keydown", { key: "Home", isComposing }),
    );
  expect(home()).toBe(false);
  view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)));
  expect(home(true)).toBe(false);
  Object.defineProperty(document.getSelection()!, "modify", { configurable: true, value: undefined });
  expect(home()).toBe(false);
  view.setProps({ editable: () => false });
  expect(home()).toBe(false);
});
