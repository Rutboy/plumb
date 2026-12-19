import { editorViewCtx } from "@milkdown/kit/core";
import { expect, it, vi } from "vitest";
import { KakDelaEditor } from "../src/lib/editor/kakdela-editor";
import { observeMarkdown } from "../src/lib/editor/markdown-observer";

it("captures a rich edit synchronously before leaving the note", async () => {
  const root = document.body.appendChild(document.createElement("div"));
  const save = vi.fn();
  const editor = new KakDelaEditor({ root, initialValue: "", extensions: [observeMarkdown(save)] });
  try {
    await editor.create();
    expect(save).not.toHaveBeenCalled();
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.insertText("Rich edit"));
      expect(save).toHaveBeenLastCalledWith("Rich edit\n");
    });
  } finally {
    await editor.destroy();
    root.remove();
  }
});
