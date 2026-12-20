import { editorViewCtx } from "@milkdown/kit/core";
import { undo } from "@milkdown/kit/prose/history";
import { TextSelection } from "@milkdown/kit/prose/state";
import { afterEach, describe, expect, it, vi } from "vitest";

import { KakDelaEditorBuilder } from "../core";

const editors: KakDelaEditorBuilder[] = [];
const roots: HTMLElement[] = [];

afterEach(async () => {
  await Promise.all(editors.splice(0).map((editor) => editor.destroy()));
  roots.splice(0).forEach((root) => root.remove());
});

async function createEditor(markdown: string) {
  const root = document.createElement("div");
  document.body.append(root);
  roots.push(root);
  const editor = new KakDelaEditorBuilder({ root, defaultValue: markdown });
  editors.push(editor);
  await editor.create();
  return editor;
}

function backspaceAt(editor: KakDelaEditorBuilder, offset: number) {
  return editor.editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    let start = -1;
    view.state.doc.descendants((node, position) => {
      if (start < 0 && node.isText) start = position;
    });
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, start + offset)));
    // jsdom has no layout. These fixtures contain single-line, LTR paragraphs.
    vi.spyOn(view, "endOfTextblock").mockImplementation(() => view.state.selection.$head.parentOffset === 0);
    const event = new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true });
    return view.someProp("handleKeyDown", (handler) => handler(view, event)) ?? false;
  });
}

describe("blockquote Backspace boundary", () => {
  it.each([
    ["> Text", "Text"],
    ["> **Text**", "**Text**"],
    ["> Text\n>\n> Next", "Text\n\n> Next"],
    ["> > Text", "> Text"],
  ])("lifts one level at the first paragraph without native DOM deletion: %s", async (markdown, expected) => {
    const editor = await createEditor(markdown);
    expect(backspaceAt(editor, 0)).toBe(true);
    expect(editor.getMarkdown().trim()).toBe(expected);
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      expect(undo(view.state, view.dispatch)).toBe(true);
    });
    expect(editor.getMarkdown().trim()).toBe(markdown);
  });

  it("leaves Backspace inside text to the normal text deletion behavior", async () => {
    const editor = await createEditor("> Text");
    expect(backspaceAt(editor, 2)).toBe(false);
    expect(editor.getMarkdown().trim()).toBe("> Text");
  });
});
