import { editorViewCtx } from "@milkdown/kit/core";
import { redo, redoDepth, undo, undoDepth } from "@milkdown/kit/prose/history";
import { TextSelection } from "@milkdown/kit/prose/state";
import { afterEach, expect, it } from "vitest";
import { KakDelaEditorBuilder } from "../../../core";
import { getBlockHandlePosition } from "../../../commands/block-position";
import {
  insertBlockAtEmptyParagraphCommand,
  runBlockInsert,
  runBlockTransform,
  transformCurrentBlockCommand,
} from "../../../commands/block";
import { blockInsertionPreview, blockInsertionPreviewKey } from "./insertion-preview";
import { getBlockMenuInsertionTarget, insertBlockMenuParagraph } from "./prepare";

let editor: KakDelaEditorBuilder;
let root: HTMLElement;
afterEach(async () => {
  await editor?.destroy();
  root?.remove();
});

it.each([
  ["Before\n\nTarget\n\nAfter", "Target"],
  ["Before\n\n## Target\n\nAfter", "Target"],
  ["Before\n\n```\nTarget\n```\n\nAfter", "Target"],
  ["Before\n\n* Target\n* Other\n\nAfter", "Target"],
  ["Before\n\n1. Target\n2. Other\n\nAfter", "Target"],
  ["Before\n\n* [ ] Target\n* [x] Other\n\nAfter", "Target"],
  ["Before\n\n1. Parent\n   1. Child\n      1. Target\n      2. Other\n   2. Sibling\n2. End\n\nAfter", "Target"],
  ["", ""],
])(
  "previews the exact insertion boundary without changing content, selection or history: %s",
  async (markdown, text) => {
    root = document.createElement("div");
    document.body.append(root);
    editor = new KakDelaEditorBuilder({ root, defaultValue: markdown });
    editor.editor.use(blockInsertionPreview);
    editor.editor.use(transformCurrentBlockCommand);
    await editor.create();
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.setProps({ handleScrollToSelection: () => true });
      let position = 0;
      view.state.doc.descendants((node, pos) => {
        if (node.isTextblock && node.textContent === text) position = pos + 1;
      });
      const target = getBlockMenuInsertionTarget(ctx, view, getBlockHandlePosition(view.state.doc, position)!)!;
      const original = view.state;
      const saved = editor.getMarkdown();
      const history = [undoDepth(original), redoDepth(original)];
      const preview = () =>
        view.dispatch(view.state.tr.setMeta(blockInsertionPreviewKey, target).setMeta("addToHistory", false));
      preview();
      expect(view.state.doc).toBe(original.doc);
      expect(view.state.selection.eq(original.selection)).toBe(true);
      expect(editor.getMarkdown()).toBe(saved);
      expect([undoDepth(view.state), redoDepth(view.state)]).toEqual(history);
      expect(blockInsertionPreviewKey.getState(view.state)!.find()[0]!.from).toBe(target.position);
      expect(view.dom.querySelector(".kakdela-block-insertion-preview")).not.toBeNull();
      // Selection changes (including focus restoration) cannot move the preview.
      view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)));
      expect(blockInsertionPreviewKey.getState(view.state)!.find()[0]!.from).toBe(target.position);
      view.dispatch(view.state.tr.setSelection(original.selection).setMeta(blockInsertionPreviewKey, null));
      expect(view.state.doc).toBe(original.doc);
      expect(view.state.selection.eq(original.selection)).toBe(true);
      expect([undoDepth(view.state), redoDepth(view.state)]).toEqual(history);
      expect(view.dom.querySelector(".kakdela-block-insertion-preview")).toBeNull();
      preview();
      insertBlockMenuParagraph(ctx, view, target);
      expect(view.state.doc.nodeAt(target.position)!.type.name).toBe("paragraph");
      expect(view.state.selection.from).toBe(target.position + 1);
      if (!target.reuseParagraph) expect(blockInsertionPreviewKey.getState(view.state)!.find()).toHaveLength(0);
      runBlockTransform(ctx, "heading-2", true, target.position);
      expect(view.state.doc.nodeAt(target.position)!.type.name).toBe("heading");
      expect(undoDepth(view.state)).toBe(history[0]! + 1);
      const inserted = view.state.doc;
      expect(undo(view.state, view.dispatch)).toBe(true);
      expect(view.state.doc.eq(original.doc)).toBe(true);
      expect(redo(view.state, view.dispatch)).toBe(true);
      expect(view.state.doc.eq(inserted)).toBe(true);
    });
  },
);

it.each(["code", "divider"] as const)(
  "inserts %s after a nested container with one undo and no ancestor changes",
  async (type) => {
    root = document.createElement("div");
    document.body.append(root);
    editor = new KakDelaEditorBuilder({ root, defaultValue: "1. Parent\n   1. Child\n   2. Other\n2. Sibling" });
    editor.editor.use([blockInsertionPreview, insertBlockAtEmptyParagraphCommand]);
    await editor.create();
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.setProps({ handleScrollToSelection: () => true });
      let position = 0;
      view.state.doc.descendants((node, pos) => {
        if (node.isTextblock && node.textContent === "Child") position = pos + 1;
      });
      const target = getBlockMenuInsertionTarget(ctx, view, getBlockHandlePosition(view.state.doc, position)!)!;
      const original = view.state.doc;
      // Cancellation preserves an existing redo branch, not just an empty history.
      view.dispatch(view.state.tr.insertText("x", 3));
      undo(view.state, view.dispatch);
      expect(redoDepth(view.state)).toBe(1);
      view.dispatch(view.state.tr.setMeta(blockInsertionPreviewKey, target).setMeta("addToHistory", false));
      view.dispatch(view.state.tr.setMeta(blockInsertionPreviewKey, null).setMeta("addToHistory", false));
      expect(undoDepth(view.state)).toBe(0);
      expect(redoDepth(view.state)).toBe(1);
      insertBlockMenuParagraph(ctx, view, target);
      runBlockInsert(ctx, type, true, target.position);
      expect(view.state.doc.nodeAt(target.position)!.type.name).toBe(type === "code" ? "code_block" : "hr");
      expect(view.state.doc.textContent).toBe(original.textContent);
      expect(undoDepth(view.state)).toBe(1);
      undo(view.state, view.dispatch);
      expect(view.state.doc.eq(original)).toBe(true);
      // A real edit invalidates the decoration immediately, rather than mapping
      // a stale operation to an unrelated block.
      view.dispatch(view.state.tr.setMeta(blockInsertionPreviewKey, target));
      view.dispatch(view.state.tr.insertText("changed", 3));
      expect(blockInsertionPreviewKey.getState(view.state)!.find()).toHaveLength(0);
    });
  },
);
