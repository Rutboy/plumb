import { commandsCtx, editorViewCtx, parserCtx } from "@milkdown/kit/core";
import { Fragment, Slice } from "@milkdown/kit/prose/model";
import { NodeSelection, TextSelection } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { undo, redo } from "@milkdown/kit/prose/history";
import { afterEach, describe, expect, it, vi } from "vitest";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkStringify from "remark-stringify";
import { KakDelaEditorBuilder } from "../../core";
import { listItem } from "./index";
import { moveCurrentBlockCommand } from "../../commands/move-block";
import { toggleCurrentTaskCommand } from "./toggle-task";
import { remarkCanceledTasks } from "./remark-canceled";
import {
  createTaskIdentityPlugin,
  editorTaskBindings,
  resetPastedTaskIdentities,
  isInternalTaskDropMove,
  refreshTaskBindings,
} from "./tasks";
import { externalMarkdownPatchMeta } from "@/lib/editor/transaction-meta";
import { prepareMarkdownForMilkdown } from "@/lib/editor/markdown-compat";
import { selectEditorText } from "@/test/editor-keyboard";
import {
  acceptMarkdownUpdate,
  applyExternalMarkdown,
  createMarkdownPersistenceController,
  createReliableMarkdownListener,
} from "@/lib/editor/milkdown-reliability";

const editors: KakDelaEditorBuilder[] = [];
afterEach(async () => {
  await Promise.all(editors.splice(0).map((editor) => editor.destroy()));
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

async function createEditor(markdown: string, ids?: string[], authoritative = true) {
  const root = document.createElement("div");
  document.body.append(root);
  const onBindingsChange = vi.fn();
  const onChange = vi.fn();
  const onDirty = vi.fn();
  const controller = createMarkdownPersistenceController(markdown);
  const tasks = {
    getBindings: () => ids?.map((id, ordinal) => ({ id, ordinal })) ?? [],
    hasAuthoritativeBindings: () => authoritative,
    onBindingsChange,
  };
  const editor = new KakDelaEditorBuilder({ root, defaultValue: prepareMarkdownForMilkdown(markdown), tasks });
  editor.addFeature(listItem);
  editor.editor.use([
    createTaskIdentityPlugin(tasks),
    toggleCurrentTaskCommand,
    moveCurrentBlockCommand,
    createReliableMarkdownListener(controller, () => ({ onChange, onDirty })),
  ]);
  editors.push(editor);
  await editor.create();
  await Promise.resolve();
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  view.setProps({ handleScrollToSelection: () => true });
  return { editor, view, onBindingsChange, onDirty, controller };
}

function clipboardTransfer() {
  const values = new Map<string, string>();
  return {
    getData: (type: string) => values.get(type) ?? "",
    setData: (type: string, value: string) => {
      values.set(type, value);
    },
    clearData: () => values.clear(),
    files: [],
    items: [],
  };
}
function clipboardEvent(view: EditorView, type: "cut" | "copy" | "paste", data: ReturnType<typeof clipboardTransfer>) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: data });
  view.dom.dispatchEvent(event);
}
function typeEditorText(view: EditorView, text: string) {
  for (const character of text) {
    const { from, to } = view.state.selection;
    let handled = false;
    view.someProp("handleTextInput", (handler) => {
      handled = Boolean(handler(view, from, to, character, () => view.state.tr.insertText(character, from, to)));
      return handled;
    });
    if (!handled) view.dispatch(view.state.tr.insertText(character, from, to));
  }
}

describe("portable task Markdown", () => {
  it("writes canonical bullets for nested tasks after editing and reopening", async () => {
    const { editor, view } = await createEditor("+ [ ] Parent\n  - [x] Child");
    view.dispatch(view.state.tr.insertText("!", TextSelection.atEnd(view.state.doc).from));
    const saved = editor.getMarkdown();
    expect(saved).toBe("* [ ] Parent\n  * [x] Child!\n");
    const ids = editorTaskBindings(view.state.doc).map((binding) => binding.id);
    expect(ids).toHaveLength(2);
    const reopened = await createEditor(saved, ids);
    expect(reopened.editor.getMarkdown()).toBe(saved);
    expect(editorTaskBindings(reopened.view.state.doc).map((binding) => binding.id)).toEqual(ids);
  });

  it.each([" ", "x", "-"])("round-trips [%s] without serializing identity", async (marker) => {
    const { editor, view } = await createEditor(`* [${marker}] Купить **кофе**\n  * дочерний пункт`);
    const bindings = editorTaskBindings(view.state.doc);
    expect(bindings).toHaveLength(1);
    expect(bindings[0].id).toMatch(/^[\da-f-]{36}$/);
    expect(editor.getMarkdown()).toContain(`* [${marker}] Купить **кофе**`);
    expect(editor.getMarkdown()).not.toContain(bindings[0].id);
    expect(editor.getMarkdown()).toContain("дочерний пункт");
    const restored = await createEditor(editor.getMarkdown());
    expect(restored.editor.getMarkdown()).toBe(editor.getMarkdown());
  });

  it.each([
    [" ", " ", "OPEN"],
    ["x", "x", "DONE"],
    ["X", "x", "DONE"],
    ["-", "-", "CANCELED"],
  ] as const)(
    "actual Markdown typing [%s] creates one task and portable [%s] output",
    async (input, output, status) => {
      const { editor, view } = await createEditor("");
      typeEditorText(view, `- [${input}] Coffee`);
      const bindings = editorTaskBindings(view.state.doc);
      expect(bindings).toHaveLength(1);
      expect(bindings[0].id).toMatch(/^[\da-f-]{36}$/);
      const item = view.state.doc.firstChild!.firstChild!;
      expect(item.attrs.checked).toBe(status === "DONE");
      expect(item.attrs.canceled).toBe(status === "CANCELED");
      expect(editor.getMarkdown()).toBe(`* [${output}] Coffee\n`);
      expect(editor.getMarkdown()).not.toContain(bindings[0].id);
      const reopened = await createEditor(editor.getMarkdown(), [bindings[0].id]);
      expect(reopened.editor.getMarkdown()).toBe(editor.getMarkdown());
      expect(editorTaskBindings(reopened.view.state.doc)[0].id).toBe(bindings[0].id);
    },
  );

  it("restores selection only once for a whole list mounted in one frame", async () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => frames.push(callback));
    const { view } = await createEditor(Array.from({ length: 50 }, (_, i) => "- Entry " + i).join("\n"));
    const dispatch = vi.spyOn(view, "dispatch");
    const caret = view.state.selection;
    for (const frame of frames.splice(0)) frame(0);
    expect(view.state.selection.eq(caret)).toBe(true);
    expect(dispatch.mock.calls.filter(([tr]) => tr.selectionSet)).toHaveLength(1);
  });

  it("does not rewind typing when the bullet NodeView's deferred selection frame runs", async () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);
    const { editor, view } = await createEditor("");
    frames.splice(0);
    typeEditorText(view, "- [");
    expect(frames.length).toBeGreaterThan(0);
    const caret = view.state.selection;
    for (const frame of frames.splice(0)) frame(0);
    expect(view.state.selection.eq(caret)).toBe(true);
    typeEditorText(view, " ] Coffee");
    expect(editor.getMarkdown()).toBe("* [ ] Coffee\n");
    expect(editorTaskBindings(view.state.doc)).toHaveLength(1);
  });

  it("recognizes cancellation only in raw first list paragraph", () => {
    const processor = unified().use(remarkParse).use(remarkGfm).use(remarkCanceledTasks).use(remarkStringify);
    const value = processor
      .processSync("- [-] Cancel\n- \\[-] Literal\n\n`- [-] Code`\n\n```md\n- [-] Fenced\n```")
      .toString();
    expect(value).toContain("* [-] Cancel");
    expect(value).toContain("* \\[-] Literal");
    expect(value).toContain("`- [-] Code`");
    expect(value).toContain("- [-] Fenced");
  });

  it("reopens canceled task through the natural checkbox command", async () => {
    const { editor, view } = await createEditor("* [-] Coffee");
    const [before] = editorTaskBindings(view.state.doc);
    selectEditorText(view, "Coffee", 1);
    editor.editor.action((ctx) => ctx.get(commandsCtx).call(toggleCurrentTaskCommand.key));
    expect(editor.getMarkdown()).toBe("* [ ] Coffee\n");
    expect(editorTaskBindings(view.state.doc)).toEqual([before]);
  });
});

describe("task identity", () => {
  it("hydrates persisted identities without raising the Markdown dirty barrier", async () => {
    const id = crypto.randomUUID();
    const { view, onDirty, onBindingsChange } = await createEditor("* [ ] Coffee", [id]);
    expect(editorTaskBindings(view.state.doc)).toEqual([{ id, ordinal: 0 }]);
    expect(onDirty).not.toHaveBeenCalled();
    expect(onBindingsChange).toHaveBeenLastCalledWith([{ id, ordinal: 0 }]);
  });

  it("keeps offline legacy identities provisional while a pasted copy receives a fresh binding", async () => {
    const { view } = await createEditor("* [ ] Milk", undefined, false);
    const original = editorTaskBindings(view.state.doc)[0];
    expect(original.unbound).toBe(true);
    const item = view.state.doc.firstChild!.firstChild!;
    const copied = resetPastedTaskIdentities(new Slice(Fragment.from(item), 0, 0));
    expect(copied.content.firstChild!.attrs.taskUnbound).toBe(false);
    view.dispatch(view.state.tr.insert(item.nodeSize + 1, copied.content));
    const next = editorTaskBindings(view.state.doc);
    expect(next[0]).toEqual(original);
    expect(next[1].unbound).toBeUndefined();
    expect(next[1].id).not.toBe(original.id);
  });

  it("resets binding ordinals for repeated Markdown parsing and a newly appended occurrence", async () => {
    const ids = [crypto.randomUUID()];
    const { editor } = await createEditor("* [ ] Coffee", ids);
    ids.push(crypto.randomUUID());
    for (let index = 0; index < 3; index++) {
      const parsed = editor.editor.action((ctx) => ctx.get(parserCtx)("* [x] Coffee\n* [ ] Coffee"));
      expect(editorTaskBindings(parsed!)).toEqual(ids.map((id, ordinal) => ({ id, ordinal })));
    }
  });

  it("preserves text edit, toggle and whole item reorder identity", async () => {
    const { editor, view } = await createEditor("* [ ] Alpha\n* [ ] Beta");
    const initial = editorTaskBindings(view.state.doc);
    selectEditorText(view, "Alpha", 5);
    view.dispatch(view.state.tr.insertText(" edited"));
    expect(editorTaskBindings(view.state.doc)).toEqual(initial);
    editor.editor.action((ctx) => ctx.get(commandsCtx).call(toggleCurrentTaskCommand.key));
    expect(editorTaskBindings(view.state.doc)).toEqual(initial);
    editor.editor.action((ctx) => ctx.get(commandsCtx).call(moveCurrentBlockCommand.key, "down"));
    expect(editorTaskBindings(view.state.doc)).toEqual([
      { id: initial[1].id, ordinal: 0 },
      { id: initial[0].id, ordinal: 1 },
    ]);
  });

  it("keeps two equal tasks distinct and gives an earlier copied item a fresh ID", async () => {
    const { view } = await createEditor("* [ ] Milk\n* [ ] Milk");
    const original = editorTaskBindings(view.state.doc);
    expect(original[0].id).not.toBe(original[1].id);
    const list = view.state.doc.firstChild!;
    const first = list.firstChild!;
    // Programmatic duplicate, like a block duplicate command, retains attrs;
    // reconciliation must favor the mapped original rather than the first row.
    view.dispatch(view.state.tr.insert(1, first));
    const next = editorTaskBindings(view.state.doc);
    expect(next[0].id).not.toBe(original[0].id);
    expect(next[1].id).toBe(original[0].id);
    expect(next[2].id).toBe(original[1].id);
  });

  it("strips copied slice IDs and assigns fresh identities on paste", async () => {
    const { view } = await createEditor("* [ ] Milk");
    const original = editorTaskBindings(view.state.doc)[0];
    const item = view.state.doc.firstChild!.firstChild!;
    const slice = resetPastedTaskIdentities(new Slice(Fragment.from(item), 0, 0));
    expect(slice.content.firstChild!.attrs.taskId).toBeNull();
    view.dispatch(view.state.tr.insert(1, slice.content));
    const next = editorTaskBindings(view.state.doc);
    expect(next[0].id).not.toBe(original.id);
    expect(next[1].id).toBe(original.id);
  });

  it.each([false, true])(
    "moves the selected of two identical tasks by cut/paste and makes repeated paste a copy (CF_HTML %s)",
    async (wrapped) => {
      const { editor, view } = await createEditor("* [ ] Milk\n* [ ] Milk\n\nAfter");
      const original = editorTaskBindings(view.state.doc);
      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, 1)));
      const data = clipboardTransfer();
      clipboardEvent(view, "cut", data);
      expect(editorTaskBindings(view.state.doc).map((binding) => binding.id)).toEqual([original[1].id]);
      expect(data.getData("text/plain")).not.toContain(original[0].id);
      expect(data.getData("text/html")).not.toContain(original[0].id);
      if (wrapped)
        data.setData(
          "text/html",
          "<html>\r\n<body>\r\n<!--StartFragment-->" +
            data.getData("text/html") +
            "<!--EndFragment-->\r\n</body>\r\n</html>",
        );
      view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)));
      clipboardEvent(view, "paste", data);
      expect(editorTaskBindings(view.state.doc).map((binding) => binding.id)).toEqual([original[1].id, original[0].id]);
      expect(editor.getMarkdown().match(/\[ \] Milk/g)).toHaveLength(2);
      view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)));
      clipboardEvent(view, "paste", data);
      const repeated = editorTaskBindings(view.state.doc);
      expect(repeated).toHaveLength(3);
      expect(repeated[2].id).not.toBe(original[0].id);
      expect(new Set(repeated.map((binding) => binding.id)).size).toBe(3);
    },
  );

  it("ordinary copy and cross-editor paste always get new identity", async () => {
    const { view } = await createEditor("* [ ] Milk\n\nAfter");
    const original = editorTaskBindings(view.state.doc)[0];
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, 1)));
    const copy = clipboardTransfer();
    clipboardEvent(view, "copy", copy);
    view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)));
    clipboardEvent(view, "paste", copy);
    expect(editorTaskBindings(view.state.doc)[1].id).not.toBe(original.id);
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, 1)));
    const cut = clipboardTransfer();
    clipboardEvent(view, "cut", cut);
    const other = await createEditor("Other");
    other.view.dispatch(other.view.state.tr.setSelection(TextSelection.atEnd(other.view.state.doc)));
    clipboardEvent(other.view, "paste", cut);
    expect(editorTaskBindings(other.view.state.doc)[0].id).not.toBe(original.id);
    view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)));
    clipboardEvent(view, "paste", cut);
    expect(editorTaskBindings(view.state.doc).some((binding) => binding.id === original.id)).toBe(false);
  });

  it("does not serialize task UUID through ProseMirror partial-selection clipboard context", async () => {
    const { view } = await createEditor("* [ ] Milk");
    const original = editorTaskBindings(view.state.doc)[0];
    selectEditorText(view, "Milk", 0, 4);
    const clipboard = view.serializeForClipboard(view.state.selection.content());
    expect(clipboard.dom.innerHTML).not.toContain(original.id);
    expect(clipboard.text).not.toContain(original.id);
    expect(clipboard.dom.innerHTML).toContain("data-pm-slice");
  });

  it("preserves a native internal drag UUID while serializing only portable clipboard data", async () => {
    const { view } = await createEditor("* [ ] Milk");
    const original = editorTaskBindings(view.state.doc)[0];
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, 1)));
    view.someProp("handleDOMEvents", (handlers) => {
      handlers.dragstart?.(view, new MouseEvent("dragstart") as DragEvent);
    });
    const clipboard = view.serializeForClipboard(view.state.selection.content());
    expect(clipboard.slice.content.firstChild!.attrs.taskId).toBeNull();
    view.dragging = { slice: clipboard.slice, move: true };
    view.someProp("handleDOMEvents", (handlers) => {
      handlers.drop?.(view, new MouseEvent("drop") as DragEvent);
    });
    let moved = clipboard.slice;
    view.someProp("transformPasted", (transform) => {
      moved = transform(moved, view, false);
    });
    expect(moved.content.firstChild!.attrs.taskId).toBe(original.id);
    view.dragging = null;
  });

  it.each(["external Markdown", "binding hydration"])("invalidates cut receipt after %s", async (change) => {
    const { editor, view } = await createEditor("* [ ] Milk\n* [ ] Coffee\n\nAfter");
    const original = editorTaskBindings(view.state.doc)[0];
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, 1)));
    const cut = clipboardTransfer();
    clipboardEvent(view, "cut", cut);
    if (change === "external Markdown") view.dispatch(view.state.tr.setMeta(externalMarkdownPatchMeta, true));
    else refreshTaskBindings(editor.editor, { getBindings: () => [{ id: crypto.randomUUID(), ordinal: 0 }] });
    view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)));
    clipboardEvent(view, "paste", cut);
    expect(editorTaskBindings(view.state.doc).some((binding) => binding.id === original.id)).toBe(false);
  });

  it("keeps the cut receipt through an unchanged binding acknowledgement", async () => {
    const { editor, view } = await createEditor("* [ ] Milk\n* [ ] Milk\n\nAfter");
    const original = editorTaskBindings(view.state.doc)[0];
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, 1)));
    const cut = clipboardTransfer();
    clipboardEvent(view, "cut", cut);
    const remaining = editorTaskBindings(view.state.doc);
    refreshTaskBindings(editor.editor, { getBindings: () => remaining });
    view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)));
    clipboardEvent(view, "paste", cut);
    expect(editorTaskBindings(view.state.doc)[1].id).toBe(original.id);
  });

  it("keeps the cut receipt when confirmed canonical Markdown echoes the same cut document", async () => {
    const { editor, view, controller } = await createEditor("* [ ] Milk\n\nAfter");
    const original = editorTaskBindings(view.state.doc)[0];
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, 1)));
    const cut = clipboardTransfer();
    clipboardEvent(view, "cut", cut);
    const confirmed = editor.getMarkdown();
    acceptMarkdownUpdate(controller, confirmed, () => undefined);
    applyExternalMarkdown(editor.editor, controller, confirmed);
    view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)));
    clipboardEvent(view, "paste", cut);
    expect(editorTaskBindings(view.state.doc)[0].id).toBe(original.id);
  });

  it("applies changed UUID bindings and resets cut receipt even when canonical Markdown is equal", async () => {
    const ids = [crypto.randomUUID(), crypto.randomUUID()];
    const { editor, view, controller } = await createEditor("* [ ] Milk\n* [ ] Coffee\n\nAfter", ids);
    const original = editorTaskBindings(view.state.doc)[0];
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, 1)));
    const cut = clipboardTransfer();
    clipboardEvent(view, "cut", cut);
    const confirmed = editor.getMarkdown();
    acceptMarkdownUpdate(controller, confirmed, () => undefined);
    const replacement = crypto.randomUUID();
    ids.splice(0, ids.length, replacement);
    applyExternalMarkdown(editor.editor, controller, confirmed);
    expect(editorTaskBindings(view.state.doc)[0].id).toBe(replacement);
    view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)));
    clipboardEvent(view, "paste", cut);
    expect(editorTaskBindings(view.state.doc)[1].id).not.toBe(original.id);
  });

  it("keeps a cut receipt when the clipboard event target was removed by the cut transaction", async () => {
    const { view } = await createEditor("* [ ] Milk\n\nAfter");
    const original = editorTaskBindings(view.state.doc)[0];
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, 1)));
    const paragraph = view.dom.querySelector("p")!;
    const cut = clipboardTransfer();
    const event = new Event("cut", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: cut });
    paragraph.dispatchEvent(event);
    expect(view.dom.contains(paragraph)).toBe(false);
    view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)));
    clipboardEvent(view, "paste", cut);
    expect(editorTaskBindings(view.state.doc)[0].id).toBe(original.id);
  });

  it("does not reuse a cut UUID when clipboard content no longer matches", async () => {
    const { view } = await createEditor("* [ ] Milk\n\nAfter");
    const original = editorTaskBindings(view.state.doc)[0];
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, 1)));
    const cut = clipboardTransfer();
    clipboardEvent(view, "cut", cut);
    cut.setData("text/plain", cut.getData("text/plain").replace("Milk", "Coffee"));
    cut.setData("text/html", cut.getData("text/html").replace("Milk", "Coffee"));
    view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)));
    clipboardEvent(view, "paste", cut);
    expect(editorTaskBindings(view.state.doc)[0].id).not.toBe(original.id);
    expect(view.state.doc.textContent).toContain("Coffee");
  });

  it.each([false, true])("distinguishes same-editor move from modifier-copy (mac=%s)", async (mac) => {
    const { view } = await createEditor("* [ ] Milk");
    const item = view.state.doc.firstChild!.firstChild!;
    const slice = new Slice(Fragment.from(item), 0, 0);
    expect(isInternalTaskDropMove(view, { altKey: false, ctrlKey: false }, mac)).toBe(false);
    view.dragging = { slice, move: true };
    expect(isInternalTaskDropMove(view, { altKey: false, ctrlKey: false }, mac)).toBe(true);
    expect(isInternalTaskDropMove(view, { altKey: mac, ctrlKey: !mac }, mac)).toBe(false);
    view.setProps({ dragCopies: () => true });
    expect(isInternalTaskDropMove(view, { altKey: false, ctrlKey: false }, mac)).toBe(false);
    view.dragging = null;
  });

  it("retains internal move identity in the actual transformPasted hook", async () => {
    const { view } = await createEditor("* [ ] Milk");
    const item = view.state.doc.firstChild!.firstChild!;
    const slice = new Slice(Fragment.from(item), 0, 0);
    view.dragging = { slice, move: true };
    view.someProp("handleDOMEvents", (handlers) => {
      handlers.drop?.(view, new MouseEvent("drop") as DragEvent);
    });
    let moved = slice;
    view.someProp("transformPasted", (transform) => {
      moved = transform(moved, view, false);
    });
    expect(moved.content.firstChild!.attrs.taskId).toBe(item.attrs.taskId);
    view.dragging = null;
    await Promise.resolve();
    let pasted = slice;
    view.someProp("transformPasted", (transform) => {
      pasted = transform(pasted, view, false);
    });
    expect(pasted.content.firstChild!.attrs.taskId).toBeNull();
  });

  it("Enter creates a different task identity without copying cancellation", async () => {
    const { view } = await createEditor("* [-] Coffee");
    const original = editorTaskBindings(view.state.doc)[0];
    selectEditorText(view, "Coffee", 6);
    view.dom.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true, cancelable: true }),
    );
    const next = editorTaskBindings(view.state.doc);
    expect(next).toHaveLength(2);
    expect(next[0].id).toBe(original.id);
    expect(next[1].id).not.toBe(original.id);
    expect(view.state.doc.firstChild!.child(1).attrs.canceled).toBe(false);
  });

  it.each([" ", "x", "-"])(
    "Enter at the start inserts a new task before original [%s] content and identity",
    async (marker) => {
      const { editor, view } = await createEditor(`* [${marker}] Coffee\n  * child`);
      const original = editorTaskBindings(view.state.doc)[0];
      selectEditorText(view, "Coffee", 0);
      view.dom.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true, cancelable: true }),
      );
      const next = editorTaskBindings(view.state.doc);
      expect(next).toHaveLength(2);
      expect(view.state.doc.firstChild!.child(0).textContent).toBe("");
      expect(view.state.doc.firstChild!.child(1).firstChild!.textContent).toBe("Coffee");
      expect(next[1].id).toBe(original.id);
      expect(next[0].id).not.toBe(original.id);
      expect(view.state.doc.firstChild!.child(0).attrs.checked).toBe(false);
      expect(view.state.doc.firstChild!.child(0).attrs.canceled).toBe(false);
      expect(view.state.doc.firstChild!.child(1).attrs.checked).toBe(marker === "x");
      expect(view.state.doc.firstChild!.child(1).attrs.canceled).toBe(marker === "-");
      expect(editor.getMarkdown()).toContain(`* [${marker}] Coffee\n  * child`);
      expect(undo(view.state, view.dispatch)).toBe(true);
      expect(editorTaskBindings(view.state.doc)).toEqual([original]);
      expect(redo(view.state, view.dispatch)).toBe(true);
      expect(editorTaskBindings(view.state.doc)[1].id).toBe(original.id);
    },
  );

  it("removes identity and cancellation when checkbox becomes ordinary list item", async () => {
    const { view } = await createEditor("* [-] Coffee");
    view.dispatch(view.state.tr.setNodeAttribute(1, "checked", null));
    expect(editorTaskBindings(view.state.doc)).toEqual([]);
    expect(view.state.doc.nodeAt(1)?.attrs.taskId).toBeNull();
    expect(view.state.doc.nodeAt(1)?.attrs.canceled).toBe(false);
  });
});
