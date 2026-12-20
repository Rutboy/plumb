import { setLanguage } from "@/i18n";
import { editorViewCtx, parserCtx } from "@milkdown/kit/core";
import { listenerCtx } from "@milkdown/kit/plugin/listener";
import { redo, undo, undoDepth } from "@milkdown/kit/prose/history";
import { EditorState, NodeSelection, TextSelection } from "@milkdown/kit/prose/state";
import { Schema } from "@milkdown/kit/prose/model";
import { CellSelection } from "@milkdown/kit/prose/tables";
import { EditorView } from "@milkdown/kit/prose/view";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { getBlockTarget } from "../../commands/block-target";
import { duplicateBlock } from "../../commands/duplicate-block";
import { getBlockMove, moveBlock } from "../../commands/move-block";
import { KakDelaEditor, type KakDelaEditorConfig } from "../../editor";
import { beginImageOperation } from "../image-block/operations";
import { editorTaskBindings } from "../list-item/tasks";
import {
  closeBlockActions,
  completeBlockRange,
  getBlockActions,
  getBlockActionItems,
  openBlockActions,
  runBlockAction,
} from "./block-actions";

// Preserve the language of the original KakDela UI assertions.
beforeEach(() => setLanguage("ru"));
afterEach(() => setLanguage("en"));

let editor: KakDelaEditor;

beforeEach(() => {
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: () => [new DOMRect(0, 0, 10, 18)],
  });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => new DOMRect(0, 0, 10, 18),
  });
});

async function setup(markdown: string, viewOnly = false, config?: Partial<KakDelaEditorConfig>) {
  const root = document.body.appendChild(document.createElement("div"));
  editor = new KakDelaEditor({ root, initialValue: markdown, experience: "mobile", viewOnly, ...config });
  const changed = vi.fn();
  editor.editor.config((ctx) => {
    ctx.get(listenerCtx).markdownUpdated(changed);
  });
  // Milkdown leaves finished initialization timers scheduled. Drain them while
  // the jsdom globals are still installed, then run all editor actions on real time.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await editor.create();
    await vi.runOnlyPendingTimersAsync();
  } finally {
    vi.useRealTimers();
  }
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  view.setProps({ handleScrollToSelection: () => true });
  return { view, changed };
}

afterEach(async () => {
  await editor?.destroy();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

it("opens and cancels without changing Markdown, selection, stored marks or history", async () => {
  const { view, changed } = await setup("First **word**\n\nSecond");
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 6, 2)));
  const { doc, selection } = view.state;
  expect(openBlockActions(view, "compact")).toBe(true);
  expect(getBlockActions(view.state)?.menu?.target.from).toBe(0);
  closeBlockActions(view);
  expect(getBlockActions(view.state)).toBeNull();
  expect(view.state.selection.eq(selection)).toBe(true);
  expect(view.state.doc).toBe(doc);
  expect(undoDepth(view.state)).toBe(0);
  expect(changed).not.toHaveBeenCalled();
});

it.each([
  [
    "paragraph",
    "First **bold** *em* [link](https://example.invalid) [[Note]] and note[^a].\n\nTail\n\n[^a]: Source\n\n[reference]: https://example.invalid",
  ],
  ["heading", "## First **bold**\n\nTail"],
  ["blockquote", "> First\n>\n> Second\n\nTail"],
  ["callout", "> [!TIP]\n> **Body**\n>\n> - One\n>   - Nested\n\nTail"],
  ["bullet_list", "- One\n  - Child\n    - Grandchild\n- Two\n\nTail"],
  ["ordered_list", "7. One\n8. Two\n\nTail"],
  ["table", "| A | B |\n| :-- | --: |\n| **cell** | |\n\nTail"],
  ["code_block", "```ts\nconst word = 'hi';\n```\n\nTail"],
  ["hr", "---\n\nTail"],
])("duplicates a whole %s and preserves both blocks on Markdown round-trip", async (type, markdown) => {
  const { view, changed } = await setup(markdown);
  const before = view.state.doc;
  const source = before.firstChild!;
  expect(source.type.name).toBe(type);
  expect(openBlockActions(view, "desktop", 0)).toBe(true);
  expect(changed).not.toHaveBeenCalled();
  expect(getBlockActionItems(view).find(({ id }) => id === "duplicate")).toMatchObject({ disabled: false });
  expect(runBlockAction(view, "duplicate")).toBe(true);
  expect(view.state.doc.firstChild).toBe(source);
  const copy = view.state.doc.child(1);
  expect(copy.content.eq(source.content)).toBe(true);
  if (type === "heading") {
    expect(copy.attrs.level).toBe(2);
    expect(copy.attrs.id).not.toBe(source.attrs.id);
  } else {
    expect(copy.eq(source)).toBe(true);
  }
  expect(getBlockActions(view.state)?.selected).toMatchObject({ startIndex: 1, endIndex: 2 });
  const saved = editor.getMarkdown();
  await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  const parsed = editor.editor.action((ctx) => ctx.get(parserCtx)(saved));
  expect(parsed?.child(0).content.eq(source.content)).toBe(true);
  expect(parsed?.child(1).content.eq(copy.content)).toBe(true);
  expect(parsed?.child(1).type.name).toBe(type);
  if (type === "paragraph") {
    expect(saved.match(/^\[\^a\]: Source$/gm)).toHaveLength(1);
    expect(saved).toContain("[reference]: https://example.invalid");
    expect(saved.match(/\[\[Note\]\]/g)).toHaveLength(2);
  }
});

it("preserves nested task status, assigns fresh UUIDs and restores the same bindings on redo", async () => {
  const { view } = await setup("- [ ] Parent\n  - [x] Child\n    - [-] Grandchild\n- [ ] Sibling", false, {
    tasks: { getBindings: () => [] },
  });
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
  const before = view.state;
  const originals = editorTaskBindings(before.doc);
  expect(openBlockActions(view, "compact")).toBe(true);
  expect(runBlockAction(view, "whole-list")).toBe(true);
  expect(runBlockAction(view, "duplicate")).toBe(true);
  const duplicated = view.state.doc;
  const bindings = editorTaskBindings(duplicated);
  expect(bindings.slice(0, 4)).toEqual(originals);
  expect(bindings).toHaveLength(8);
  expect(new Set(bindings.map(({ id }) => id)).size).toBe(8);
  expect(bindings.slice(4).every(({ id }) => /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id))).toBe(true);
  expect(editor.getMarkdown().match(/\[-\] Grandchild/g)).toHaveLength(2);
  expect(undo(view.state, view.dispatch)).toBe(true);
  expect(view.state.doc.eq(before.doc)).toBe(true);
  expect(view.state.selection.eq(before.selection)).toBe(true);
  expect(redo(view.state, view.dispatch)).toBe(true);
  expect(view.state.doc.eq(duplicated)).toBe(true);
  expect(editorTaskBindings(view.state.doc)).toEqual(bindings);
});

it("disables copying a list while one of its descendants is being moved", async () => {
  const pending = new Set<string>();
  const { view } = await setup("- [ ] Parent\n  - [x] Child", false, {
    tasks: { getBindings: () => [], getPendingMoveIds: () => pending },
  });
  pending.add(editorTaskBindings(view.state.doc)[1]!.id);
  const original = view.state.doc;
  expect(openBlockActions(view, "desktop", 0)).toBe(true);
  expect(getBlockActionItems(view).find(({ id }) => id === "duplicate")).toMatchObject({ disabled: true });
  expect(runBlockAction(view, "duplicate")).toBe(false);
  expect(view.state.doc).toBe(original);
  pending.clear();
  expect(runBlockAction(view, "duplicate")).toBe(true);
});

it("keeps a legacy offline task provisional while giving the duplicate its own explicit binding", async () => {
  const { view } = await setup("- [ ] Existing", false, {
    tasks: { getBindings: () => [], hasAuthoritativeBindings: () => false },
  });
  const [original] = editorTaskBindings(view.state.doc);
  expect(original?.unbound).toBe(true);
  expect(openBlockActions(view, "compact")).toBe(true);
  expect(runBlockAction(view, "duplicate")).toBe(true);
  const [source, copy] = editorTaskBindings(view.state.doc);
  expect(source).toEqual(original);
  expect(copy?.id).not.toBe(source?.id);
  expect(copy).toEqual({ id: copy?.id, ordinal: 1 });
});

it("creates independently undoable copies between consecutive edits", async () => {
  const { view } = await setup("First\n\nLast");
  view.dispatch(view.state.tr.insertText("!", 6));
  const before = view.state;
  expect(openBlockActions(view, "desktop", 0)).toBe(true);
  expect(runBlockAction(view, "duplicate")).toBe(true);
  expect(openBlockActions(view, "compact")).toBe(true);
  expect(runBlockAction(view, "duplicate")).toBe(true);
  const copy = getBlockActions(view.state)!.selected!;
  view.dispatch(view.state.tr.insertText("X", copy.from + 1));
  expect(undoDepth(view.state)).toBe(4);
  expect(undo(view.state, view.dispatch)).toBe(true);
  expect(view.state.doc.child(2).textContent).toBe("First!");
  expect(undo(view.state, view.dispatch)).toBe(true);
  expect(view.state.doc.child(2).textContent).toBe("Last");
  expect(undo(view.state, view.dispatch)).toBe(true);
  expect(view.state.doc.eq(before.doc)).toBe(true);
  expect(view.state.selection.eq(before.selection)).toBe(true);
});

it("disables copying both an image and a container with an inline image", async () => {
  const { view, changed } = await setup(
    '![Hero](/favicon.ico "Hero")\n\n> Text ![Inline](/favicon.ico "Inline")',
    false,
    {
      images: { enabled: true, upload: async () => "" },
    },
  );
  const document = view.state.doc;
  for (const pos of [0, document.firstChild!.nodeSize]) {
    expect(openBlockActions(view, "desktop", pos)).toBe(true);
    expect(getBlockActionItems(view).find(({ id }) => id === "duplicate")).toMatchObject({ disabled: true });
    expect(runBlockAction(view, "duplicate")).toBe(false);
    closeBlockActions(view);
  }
  expect(view.state.doc).toBe(document);
  expect(undoDepth(view.state)).toBe(0);
  expect(changed).not.toHaveBeenCalled();
});

it("keeps a managed audio link inside a text block non-duplicable even without the audio feature", async () => {
  const { view, changed } = await setup(
    "Text [Audio][clip]\n\n[clip]: /api/audio/11111111-1111-4111-8111-111111111111",
  );
  const before = view.state.doc;
  expect(openBlockActions(view, "desktop", 0)).toBe(true);
  expect(getBlockActionItems(view).find(({ id }) => id === "duplicate")).toMatchObject({ disabled: true });
  expect(runBlockAction(view, "duplicate")).toBe(false);
  expect(view.state.doc).toBe(before);
  expect(changed).not.toHaveBeenCalled();
});

it("undo from an external table grip returns the selection to the source table", async () => {
  const { view } = await setup("Outside\n\n| A |\n| --- |\n| B |\n\nTail");
  const { doc } = view.state;
  const table = doc.firstChild!.nodeSize;
  view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, 2)));
  expect(openBlockActions(view, "desktop", table)).toBe(true);
  expect(runBlockAction(view, "duplicate")).toBe(true);
  expect(view.state.selection.from).toBeGreaterThan(table + doc.child(1).nodeSize);
  expect(undo(view.state, view.dispatch)).toBe(true);
  expect(view.state.doc.eq(doc)).toBe(true);
  expect(view.state.selection.from).toBeGreaterThan(table);
  expect(view.state.selection.to).toBeLessThan(table + doc.child(1).nodeSize);
});

it("duplicates a terminal table without introducing a trailing paragraph in the saved Markdown", async () => {
  const { view } = await setup("First\n\n| A |\n| --- |\n| B |");
  const before = editor.getMarkdown();
  const table = view.state.doc.firstChild!.nodeSize;
  expect(openBlockActions(view, "desktop", table)).toBe(true);
  expect(runBlockAction(view, "duplicate")).toBe(true);
  expect(view.state.doc.lastChild?.type.name).toBe("table");
  expect(undo(view.state, view.dispatch)).toBe(true);
  expect(editor.getMarkdown()).toBe(before);
  expect(redo(view.state, view.dispatch)).toBe(true);
  expect(view.state.doc.lastChild?.type.name).toBe("table");
});

it("relabels only the new and following siblings when copying an ordered item", async () => {
  const { view } = await setup("7. First\n8. Next\n\nTail");
  const before = view.state.doc.firstChild!;
  expect(openBlockActions(view, "desktop", 1)).toBe(true);
  expect(runBlockAction(view, "duplicate")).toBe(true);
  const list = view.state.doc.firstChild!;
  expect(list.firstChild).toBe(before.firstChild);
  expect(list.content.content.map((item) => [item.attrs.label, item.textContent])).toEqual([
    ["7.", "First"],
    ["8.", "First"],
    ["9.", "Next"],
  ]);
  expect(undo(view.state, view.dispatch)).toBe(true);
  expect(view.state.doc.firstChild?.eq(before)).toBe(true);
});

it("rejects schema-locked insertion, an invalid boundary and readonly without dispatching", () => {
  const schema = new Schema({
    nodes: {
      doc: { content: "paragraph" },
      paragraph: { content: "text*", toDOM: () => ["p", 0] },
      text: {},
    },
  });
  const doc = schema.node("doc", null, [schema.node("paragraph", null, schema.text("Locked container"))]);
  const view = new EditorView(document.body, { state: EditorState.create({ doc }) });
  const target = getBlockTarget(view.state, { handle: 0 })!;
  const dispatch = vi.fn();
  try {
    expect(duplicateBlock(view, target, dispatch)).toBe(false);
    expect(duplicateBlock(view, { ...target, to: target.to - 1 }, dispatch)).toBe(false);
    view.setProps({ editable: () => false });
    expect(duplicateBlock(view, target, dispatch)).toBe(false);
    expect(view.state.doc).toBe(doc);
    expect(dispatch).not.toHaveBeenCalled();
  } finally {
    view.destroy();
  }
});

it("moves a whole table from a cell caret and retains the cell, structure and history", async () => {
  const { view, changed } = await setup("First\n\n| A | B |\n| :-- | --: |\n| **cell** | |\n\nLast");
  let cell = 0;
  view.state.doc.descendants((node, pos) => {
    if (node.isTextblock && node.textContent === "cell") cell = pos + 2;
  });
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, cell)));
  const before = view.state;
  expect(openBlockActions(view, "compact")).toBe(true);
  expect(runBlockAction(view, "move-up")).toBe(true);
  expect(view.state.doc.firstChild).toBe(before.doc.child(1));
  expect(view.state.selection.$head.parent.textContent).toBe("cell");
  expect(view.state.selection.$head.parentOffset).toBe(1);
  await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  expect(undo(view.state, view.dispatch)).toBe(true);
  expect(view.state.doc.eq(before.doc)).toBe(true);
  expect(redo(view.state, view.dispatch)).toBe(true);
  expect(view.state.doc.firstChild?.eq(before.doc.child(1))).toBe(true);
});

it("keeps a table at either document edge and does not promote the trailing editing line", async () => {
  const { view } = await setup("| A |\n| --- |\n| B |\n\nLast");
  expect(openBlockActions(view, "desktop", 0)).toBe(true);
  expect(runBlockAction(view, "move-up")).toBe(false);
  expect(runBlockAction(view, "move-down")).toBe(true);
  expect(view.state.doc.child(1).type.name).toBe("table");
  expect(view.state.doc.lastChild?.type.name).toBe("paragraph");
  const moved = getBlockActions(view.state)?.selected;
  expect(moved?.startIndex).toBe(1);
  expect(openBlockActions(view, "compact")).toBe(true);
  expect(runBlockAction(view, "move-down")).toBe(false);
  expect(undoDepth(view.state)).toBe(1);
  expect(runBlockAction(view, "move-up")).toBe(true);
  expect(view.state.doc.firstChild?.type.name).toBe("table");
  expect(editor.getMarkdown()).not.toContain("<br");
});

it("swaps adjacent tables through the external menu retaining a backwards cell selection", async () => {
  const { view } = await setup(
    "Before\n\n| A | B |\n| --- | :---: |\n| C | |\n\n| Second |\n| ---: |\n| [Link](https://example.invalid) |\n\nAfter",
  );
  const previous = view.state.doc;
  const firstTable = previous.child(0).nodeSize;
  const cells: number[] = [];
  previous.nodesBetween(firstTable, firstTable + previous.child(1).nodeSize, (node, pos) => {
    if (node.type.spec.tableRole === "cell") cells.push(pos);
  });
  const selection = CellSelection.create(previous, cells[1], cells[0]);
  view.dispatch(view.state.tr.setSelection(selection));
  expect(openBlockActions(view, "compact")).toBe(true);
  expect(runBlockAction(view, "move-down")).toBe(true);
  expect(view.state.doc.child(1)).toBe(previous.child(2));
  expect(view.state.doc.child(2)).toBe(previous.child(1));
  const actual = view.state.selection;
  expect(actual).toBeInstanceOf(CellSelection);
  if (!(actual instanceof CellSelection)) throw new Error("Missing cell selection");
  expect(actual.$anchorCell.pos - selection.$anchorCell.pos).toBe(previous.child(2).nodeSize);
  expect(actual.$headCell.pos - selection.$headCell.pos).toBe(previous.child(2).nodeSize);
  expect(undo(view.state, view.dispatch)).toBe(true);
  expect(view.state.selection.eq(selection)).toBe(true);
});

it("keeps group preview passive and moves the whole mixed range at the chosen boundary", async () => {
  const { view, changed } = await setup(
    '# Section\n\n* [ ] One\n  * [x] Nested\n\n| A | B |\n| --- | --- |\n| **cell** | |\n\n![Image](/favicon.ico "Caption")\n\nAfter\n\nFinal',
    false,
    {
      images: { enabled: true, upload: async () => "" },
      tasks: { getBindings: () => [] },
    },
  );
  const document = view.state.doc;
  const priorBindings = editorTaskBindings(document);
  const to = document.content.size - document.lastChild!.nodeSize - document.child(4).nodeSize;
  view.dispatch(view.state.tr.setSelection(TextSelection.create(document, 2, to + 1)));
  const selection = view.state.selection;
  expect(openBlockActions(view, "compact")).toBe(true);
  expect(runBlockAction(view, "choose-destination")).toBe(true);
  expect(view.state.selection.eq(selection)).toBe(true);
  expect(view.state.doc).toBe(document);
  expect(undoDepth(view.state)).toBe(0);
  expect(changed).not.toHaveBeenCalled();

  const insertion = view.dom.querySelector<HTMLButtonElement>(".editor-block-move-insert")!;
  insertion.click();
  expect(view.state.doc.firstChild).toBe(document.child(4));
  for (let index = 0; index < 4; index += 1) expect(view.state.doc.child(index + 1)).toBe(document.child(index));
  expect(editorTaskBindings(view.state.doc)).toEqual(priorBindings);
  expect(view.state.selection.$anchor.parent.textContent).toBe("Section");
  const saved = editor.getMarkdown();
  expect(saved).toMatch(/^After\s+# Section[\s\S]*\*\*cell\*\*[\s\S]*\/favicon.ico[\s\S]*Final/);
  expect(undo(view.state, view.dispatch)).toBe(true);
  expect(view.state.doc.eq(document)).toBe(true);
  expect(editorTaskBindings(view.state.doc)).toEqual(priorBindings);
  expect(getBlockActions(view.state)?.selected).toMatchObject({ startIndex: 0, endIndex: 4 });
  expect(redo(view.state, view.dispatch)).toBe(true);
  expect(editor.getMarkdown()).toBe(saved);
  expect(getBlockActions(view.state)?.selected).toMatchObject({ startIndex: 1, endIndex: 5 });
});

it("rejects a stale source, interior destination, and pending image without undoing or saving", async () => {
  const { view, changed } = await setup('First\n\n![Image](/favicon.ico "Caption")\n\nLast', false, {
    images: { enabled: true, upload: async () => "" },
  });
  const document = view.state.doc;
  const image = document.child(0).nodeSize;
  const target = getBlockTarget(view.state, { handle: image })!;
  const dispatch = vi.fn();
  expect(moveBlock(view.state, target, target.from, dispatch, view)).toBe(false);
  expect(moveBlock(view.state, target, 1, dispatch, view)).toBe(false);
  const imageOperation = beginImageOperation(view, image)!;
  expect(getBlockMove(view.state, target, "up", view)).toBeNull();
  expect(moveBlock(view.state, target, "down", dispatch, view)).toBe(false);
  expect(dispatch).not.toHaveBeenCalled();
  expect(view.state.doc).toBe(document);
  expect(undoDepth(view.state)).toBe(0);
  expect(changed).not.toHaveBeenCalled();
  expect(imageOperation.commit("/favicon.ico?replacement=1")).toBe(true);
  expect(moveBlock(view.state, target, "up", dispatch, view)).toBe(false);
  expect(openBlockActions(view, "compact")).toBe(true);
  expect(runBlockAction(view, "move-up")).toBe(true);
  expect(view.state.doc.firstChild?.attrs.src).toBe("/favicon.ico?replacement=1");
});

it("invalidates captured operations even when an edit leaves the same numeric position", async () => {
  const { view } = await setup("- A\n- B\n\nLast");
  expect(openBlockActions(view, "compact")).toBe(true);
  expect(getBlockActionItems(view).map(({ id, disabled }) => [id, Boolean(disabled)])).toEqual([
    ["move-up", true],
    ["move-down", false],
    ["choose-destination", false],
    ["whole-list", false],
    ["duplicate", false],
  ]);
  view.dispatch(view.state.tr.insertText("X", 3));
  expect(getBlockActions(view.state)).toBeNull();
  expect(runBlockAction(view, "whole-list")).toBe(false);
});

it("preserves native desktop whole-node clipboard selection and restores stored marks on dismissal", async () => {
  const { view, changed } = await setup("First\n\n- [ ] Task A\n- [ ] Task B");
  const caret = TextSelection.create(view.state.doc, 2);
  const bold = view.state.schema.marks.strong.create();
  view.dispatch(view.state.tr.setSelection(caret).setStoredMarks([bold]));
  const task = view.state.doc.firstChild!.nodeSize + 1;
  expect(openBlockActions(view, "desktop", task)).toBe(true);
  expect(view.state.selection).toBeInstanceOf(NodeSelection);
  expect(view.state.selection.content().content.firstChild?.textContent).toBe("Task A");
  closeBlockActions(view);
  expect(view.state.selection.eq(caret)).toBe(true);
  expect(view.state.storedMarks).toEqual([bold]);
  const first = NodeSelection.create(view.state.doc, 0);
  view.dispatch(view.state.tr.setSelection(first));
  expect(openBlockActions(view, "desktop", task)).toBe(true);
  expect(view.state.selection.from).toBe(task);
  closeBlockActions(view);
  expect(view.state.selection.eq(first)).toBe(true);
  expect(undoDepth(view.state)).toBe(0);
  expect(changed).not.toHaveBeenCalled();
});

it("expands a desktop task selection to its nearest list without changing Markdown", async () => {
  const { view, changed } = await setup("- Parent\n  - [ ] Child A\n  - [x] Child B\n\nAfter");
  const { doc, selection } = view.state;
  let child = -1;
  doc.descendants((node, pos) => {
    if (node.type.name === "list_item" && node.textContent === "Child A") child = pos;
  });
  expect(openBlockActions(view, "desktop", child)).toBe(true);
  expect(runBlockAction(view, "whole-list")).toBe(true);
  expect((view.state.selection as NodeSelection).node.childCount).toBe(2);
  expect(getBlockActions(view.state)?.menu?.target.$from.nodeAfter?.textContent).toBe("Child AChild B");
  closeBlockActions(view, true);
  expect(view.state.selection.eq(selection)).toBe(true);
  expect(view.state.doc).toBe(doc);
  expect(undoDepth(view.state)).toBe(0);
  expect(changed).not.toHaveBeenCalled();
});

it("chooses a touch range across list and table wrappers, then releases it on editor selection change", async () => {
  const { view, changed } = await setup("# Title\n\n- One\n- Two\n\n| A | B |\n| - | - |\n| C | D |\n\nLast");
  const { selection, doc } = view.state;
  expect(openBlockActions(view, "compact")).toBe(true);
  expect(runBlockAction(view, "select-neighbors")).toBe(true);
  const { picker } = getBlockActions(view.state)!;
  expect(picker?.candidate.$from.nodeAfter?.type.name).toBe("bullet_list");
  view.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  const end = getBlockActions(view.state)?.picker?.candidate;
  expect(end?.$from.nodeAfter?.type.name).toBe("table");
  expect(completeBlockRange(view, end!)).toBe(true);
  expect(getBlockActions(view.state)?.decorations.find()).toHaveLength(3);
  expect(openBlockActions(view, "compact")).toBe(true);
  expect(getBlockActions(view.state)?.menu?.target.to).toBe(end?.to);
  expect(view.state.doc).toBe(doc);
  expect(view.state.selection.eq(selection)).toBe(true);
  expect(undoDepth(view.state)).toBe(0);
  expect(changed).not.toHaveBeenCalled();
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2)));
  expect(getBlockActions(view.state)).toBeNull();
});

it("keeps a native table caret when the desktop handle targets the outer table", async () => {
  const { view } = await setup("First\n\n| A | B |\n| - | - |\n| C | D |");
  const table = view.state.doc.firstChild!.nodeSize;
  const caret = TextSelection.near(view.state.doc.resolve(table + 3));
  view.dispatch(view.state.tr.setSelection(caret));
  expect(openBlockActions(view, "desktop", table)).toBe(true);
  expect(getBlockActions(view.state)?.menu?.target.from).toBe(table);
  expect(view.state.selection.eq(caret)).toBe(true);
  closeBlockActions(view);
  expect(view.state.selection.eq(caret)).toBe(true);
});

it("captures a task checkbox as a range endpoint without toggling or leaking its compatibility click", async () => {
  const { view, changed } = await setup("First\n\n- [ ] Task A\n- [x] Task B\n\nLast");
  const position = view.state.doc.firstChild!.nodeSize;
  const doc = view.state.doc;
  expect(openBlockActions(view, "compact")).toBe(true);
  expect(runBlockAction(view, "select-neighbors")).toBe(true);
  const checkbox = view.dom.querySelector('[role="checkbox"]')!;
  expect(checkbox).not.toBeNull();
  vi.spyOn(view, "posAtCoords").mockReturnValue({ pos: position + 3, inside: position + 1, affinity: 0 });
  const underlying = vi.fn();
  checkbox.addEventListener("pointerdown", underlying);
  checkbox.addEventListener("click", underlying);
  for (const type of ["pointerdown", "pointerup", "click"]) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, detail: 1 });
    Object.defineProperty(event, "pointerId", { value: 7 });
    checkbox.dispatchEvent(event);
  }
  expect(getBlockActions(view.state)?.selected?.endIndex).toBe(2);
  expect(underlying).not.toHaveBeenCalled();
  expect(view.state.doc).toBe(doc);
  expect(changed).not.toHaveBeenCalled();
});

it("gates the available operations by surface and live editability", async () => {
  const { view } = await setup("First\n\nSecond");
  expect(openBlockActions(view, "desktop", 0)).toBe(true);
  expect(getBlockActionItems(view).map(({ id }) => id)).toEqual([
    "move-up",
    "move-down",
    "choose-destination",
    "select-neighbors",
    "duplicate",
  ]);
  expect(openBlockActions(view, "compact")).toBe(true);
  expect(getBlockActionItems(view).map(({ id }) => id)).toEqual([
    "move-up",
    "move-down",
    "choose-destination",
    "select-neighbors",
    "duplicate",
  ]);
  editor.setReadonly(true);
  expect(getBlockActionItems(view)).toEqual([]);
  expect(runBlockAction(view, "select-neighbors")).toBe(false);
  expect(openBlockActions(view, "compact")).toBe(false);
  await vi.waitFor(() => expect(getBlockActions(view.state)).toBeNull());
});

it("returns to the explicit group when its destination picker is cancelled", async () => {
  const { view, changed } = await setup("First\n\nSecond\n\nThird");
  const { doc, selection } = view.state;
  expect(openBlockActions(view, "desktop", 0)).toBe(true);
  expect(runBlockAction(view, "select-neighbors")).toBe(true);
  const candidate = getBlockActions(view.state)!.picker!.candidate;
  expect(view.state.selection.eq(selection)).toBe(true);
  expect(completeBlockRange(view, candidate)).toBe(true);
  const selected = getBlockActions(view.state)!.selected;
  expect(openBlockActions(view, "desktop", 0)).toBe(true);
  expect(runBlockAction(view, "choose-destination")).toBe(true);
  view.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  expect(getBlockActions(view.state)?.moving).toBeUndefined();
  expect(getBlockActions(view.state)?.selected).toBe(selected);
  expect(view.state.doc).toBe(doc);
  expect(view.state.selection.eq(selection)).toBe(true);
  expect(undoDepth(view.state)).toBe(0);
  expect(changed).not.toHaveBeenCalled();
});

it("omits management in view-only projections", async () => {
  const { view } = await setup("First\n\nSecond", true);
  expect(openBlockActions(view, "compact")).toBe(false);
  expect(view.dom.parentElement?.querySelector('[aria-label="Действия блока"]')).toBeNull();
});
