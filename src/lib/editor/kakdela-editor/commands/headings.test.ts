import { editorViewCtx, parserCtx } from "@milkdown/kit/core";
import { TextSelection } from "@milkdown/kit/prose/state";
import { afterEach, expect, it } from "vitest";
import { KakDelaEditorBuilder } from "../core";

let editor: KakDelaEditorBuilder;
afterEach(async () => {
  await editor?.destroy();
  document.body.replaceChildren();
});

it.each([
  [2, 1, 3],
  [5, 3, 6],
])("ED-35 preserves the existing heading increment: H%s + %s hashes → H%s", async (initial, count, expected) => {
  editor = new KakDelaEditorBuilder({
    root: document.body.appendChild(document.createElement("div")),
    defaultValue: `${"#".repeat(initial)} Tail`,
  });
  await editor.create();
  editor.editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    view.setProps({ handleScrollToSelection: () => true });
    view.focus();
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));
    for (const character of `${"#".repeat(count)} `) {
      const { from, to } = view.state.selection;
      const handled = view.someProp("handleTextInput", (handler) =>
        handler(view, from, to, character, () => view.state.tr.insertText(character)),
      );
      if (!handled) view.dispatch(view.state.tr.insertText(character));
    }
    expect(view.state.doc.firstChild!.attrs.level).toBe(expected);
    expect(view.state.doc.firstChild!.textContent).toBe("Tail");
  });
});

it.each([1, 2, 3, 4, 5, 6, 7, 8, 12])("ED-35 typing %s hashes agrees with Markdown import", async (count) => {
  editor = new KakDelaEditorBuilder({ root: document.body.appendChild(document.createElement("div")) });
  await editor.create();
  editor.editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    view.setProps({ handleScrollToSelection: () => true });
    view.focus();
    const hashes = "#".repeat(count);
    for (const character of `${hashes} `) {
      const { from, to } = view.state.selection;
      const handled = view.someProp("handleTextInput", (handler) =>
        handler(view, from, to, character, () => view.state.tr.insertText(character)),
      );
      if (!handled) view.dispatch(view.state.tr.insertText(character));
    }
    const node = view.state.doc.firstChild!;
    expect(node.type.name).toBe(count <= 6 ? "heading" : "paragraph");
    if (count <= 6) expect(node.attrs.level).toBe(count);
    else expect(node.textContent).toBe(`${hashes} `);
    const imported = ctx.get(parserCtx)(`${hashes} Literal`)!;
    expect(imported.firstChild!.type.name).toBe(node.type.name);
  });
});
