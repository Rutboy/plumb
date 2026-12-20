import { editorViewCtx, serializerCtx } from "@milkdown/kit/core";
import { redo, undo } from "@milkdown/kit/prose/history";
import { NodeSelection } from "@milkdown/kit/prose/state";
import { expect, it } from "vitest";
import { collectNoteFileReferences, formatNoteFileMarkdown } from "@/lib/note-files/markdown";
import { getBlockTargetRange } from "../../commands/block-target";
import { duplicateBlock } from "../../commands/duplicate-block";
import { moveBlock } from "../../commands/move-block";
import { KakDelaEditorBuilder } from "../../core";
import { blockActions, getBlockActionItems, openBlockActions, runBlockAction } from "../block-edit/block-actions";
import { noteFileRemarkPlugin, noteFileSchema } from "./schema";

it("moves an attachment in a group and duplicates its link through Undo and Redo", async () => {
  const assetId = "97669c50-65a0-4c94-b736-7273c13f3c07";
  const block = formatNoteFileMarkdown(assetId, "Требования.pdf");
  const editor = new KakDelaEditorBuilder({
    root: document.createElement("div"),
    defaultValue: `До\n\n${block}\nСледом\n\nКонец`,
  });
  editor.editor.use([noteFileRemarkPlugin, noteFileSchema].flat());
  await editor.create();
  try {
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      const serialize = () => ctx.get(serializerCtx)(view.state.doc);
      const from = view.state.doc.child(0).nodeSize;
      const group = getBlockTargetRange(view.state.doc, from, 2)!;
      expect(moveBlock(view.state, group, "down", (tr) => view.dispatch(tr), view)).toBe(true);
      expect(serialize()).toMatch(/До\n\nКонец\n\n\[Требования\.pdf\].+\n\nСледом/);
      const position = from + view.state.doc.child(1).nodeSize;
      const target = getBlockTargetRange(view.state.doc, position, 1)!;
      expect(duplicateBlock(view, target, (tr) => view.dispatch(tr))).toBe(true);
      expect(collectNoteFileReferences(serialize()).map((file) => file.id)).toEqual([assetId, assetId]);
      expect(undo(view.state, view.dispatch)).toBe(true);
      expect(collectNoteFileReferences(serialize()).map((file) => file.id)).toEqual([assetId]);
      expect(redo(view.state, view.dispatch)).toBe(true);
      expect(collectNoteFileReferences(serialize()).map((file) => file.id)).toEqual([assetId, assetId]);
    });
  } finally {
    await editor.destroy();
  }
});

it.each(["desktop", "compact"] as const)(
  "removes only the selected attachment link from the %s menu and restores it with Undo",
  async (presentation) => {
    const assetId = "97669c50-65a0-4c94-b736-7273c13f3c07";
    const file = formatNoteFileMarkdown(assetId, "Требования.pdf").trim();
    const editor = new KakDelaEditorBuilder({
      root: document.createElement("div"),
      defaultValue: `До\n\n${file}\n\nМежду\n\n${file}\n\nПосле`,
    });
    editor.editor.use([noteFileRemarkPlugin, noteFileSchema, blockActions].flat());
    await editor.create();
    try {
      editor.editor.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        view.setProps({ handleScrollToSelection: () => true });
        const serialize = () => ctx.get(serializerCtx)(view.state.doc);
        const before = serialize();
        const from = view.state.doc.child(0).nodeSize;
        view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, from)));
        expect(openBlockActions(view, presentation, from)).toBe(true);
        expect(serialize()).toBe(before);
        expect(getBlockActionItems(view).map((item) => item.id)).toContain("remove-note-file");
        expect(runBlockAction(view, "remove-note-file")).toBe(true);
        expect(serialize().trim()).toBe(`До\n\nМежду\n\n${file}\n\nПосле`);
        expect(undo(view.state, view.dispatch)).toBe(true);
        expect(serialize()).toBe(before);
        expect(redo(view.state, view.dispatch)).toBe(true);
        expect(collectNoteFileReferences(serialize()).map((reference) => reference.id)).toEqual([assetId]);
      });
    } finally {
      await editor.destroy();
    }
  },
);
