import { editorViewCtx } from "@milkdown/kit/core";
import { TextSelection } from "@milkdown/kit/prose/state";
import { expect, it } from "vitest";
import { setLanguage } from "../src/i18n";
import { KakDelaEditor } from "../src/lib/editor/kakdela-editor";
import { blockActionsLabel } from "../src/lib/editor/kakdela-editor/feature/block-edit/block-actions-menu";
import { imageSizeSelection } from "../src/lib/editor/kakdela-editor/feature/image-block/controls";

it("uses the chosen language for editor labels and decorations after startup", async () => {
  const root = document.body.appendChild(document.createElement("div"));
  const editor = new KakDelaEditor({ root, initialValue: "Text" });
  try {
    setLanguage("ru");
    expect(blockActionsLabel()).toBe("Действия блока");
    expect(imageSizeSelection(25, 100).label).toBe("Маленький");
    await editor.create();
    editor.editor.action((ctx) => {
      const { state, dispatch } = ctx.get(editorViewCtx);
      const tx = state.tr.insert(state.doc.content.size, state.schema.nodes.paragraph.create());
      dispatch(tx.setSelection(TextSelection.create(tx.doc, tx.doc.content.size - 1)));
    });
    expect(root.querySelector(".kakdela-slash-placeholder")).toHaveAttribute(
      "data-placeholder",
      "Начните писать или введите /, чтобы открыть меню",
    );
    setLanguage("en");
    expect(blockActionsLabel()).toBe("Block actions");
    expect(imageSizeSelection(25, 100).label).toBe("Small");
  } finally {
    setLanguage("en");
    await editor.destroy();
    root.remove();
  }
});
