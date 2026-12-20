import { editorViewCtx } from "@milkdown/kit/core";
import { redo, undo } from "@milkdown/kit/prose/history";
import { afterEach, describe, expect, it } from "vitest";
import { KakDelaEditorBuilder } from "../../core";
import { createEditorKeymap } from "../../commands/shortcuts";
import { toggleCurrentTaskCommand } from "./toggle-task";
import { pressEditorKey, selectEditorText } from "@/test/editor-keyboard";

const editors: KakDelaEditorBuilder[] = [];
afterEach(async () => {
  await Promise.all(editors.splice(0).map((editor) => editor.destroy()));
  document.body.replaceChildren();
});

async function createEditor(markdown: string, mac: boolean, shortcuts = true) {
  const root = document.createElement("div");
  document.body.append(root);
  const editor = new KakDelaEditorBuilder({ root, defaultValue: markdown });
  editors.push(editor);
  if (shortcuts) editor.editor.use([toggleCurrentTaskCommand, ...createEditorKeymap(mac)]);
  await editor.create();
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  view.setProps({ handleScrollToSelection: () => true });
  return { editor, view };
}

describe.each([false, true])("task shortcut (mac=%s)", (mac) => {
  it.each([false, true])("toggles checked=%s with selection, Markdown, undo and redo intact", async (checked) => {
    const { editor, view } = await createEditor(`* [${checked ? "x" : " "}] Alpha\n* [ ] Beta`, mac);
    selectEditorText(view, "Alpha", 2);
    const before = view.state;
    expect(pressEditorKey(view.dom, mac, "Enter").defaultPrevented).toBe(true);
    expect(editor.getMarkdown()).toBe(`* [${checked ? " " : "x"}] Alpha\n* [ ] Beta\n`);
    expect(view.state.selection.eq(before.selection)).toBe(true);
    const after = view.state.doc;
    expect(undo(view.state, view.dispatch)).toBe(true);
    expect(view.state.doc.eq(before.doc)).toBe(true);
    expect(redo(view.state, view.dispatch)).toBe(true);
    expect(view.state.doc.eq(after)).toBe(true);
    const restored = await createEditor(editor.getMarkdown(), mac);
    expect(restored.editor.getMarkdown()).toBe(editor.getMarkdown());
    view.focus();
    pressEditorKey(view.dom, mac, "Enter");
    expect(view.state.doc.eq(before.doc)).toBe(true);
  });

  it("toggles only the nearest task, preserving its children", async () => {
    const { editor, view } = await createEditor("* [ ] Parent\n  * [ ] Alpha\n    * Child", mac);
    selectEditorText(view, "Alpha", 1);
    pressEditorKey(view.dom, mac, "Enter");
    const checks: boolean[] = [];
    view.state.doc.descendants((node) => {
      if (typeof node.attrs.checked === "boolean") checks.push(node.attrs.checked);
    });
    expect(checks).toEqual([false, true]);
    expect(editor.getMarkdown()).toContain("Child");
  });

  it.each(["Alpha", "* Alpha", "* [ ] Parent\n  * Alpha", "| Alpha |\n| --- |\n| Beta |\n\nAfter"])(
    "preserves existing non-task behavior: %s",
    async (markdown) => {
      const baseline = await createEditor(markdown, mac, false);
      selectEditorText(baseline.view, "Alpha", 2);
      pressEditorKey(baseline.view.dom, mac, "Enter");
      const { editor, view } = await createEditor(markdown, mac);
      selectEditorText(view, "Alpha", 2);
      pressEditorKey(view.dom, mac, "Enter");
      expect(editor.getMarkdown()).toBe(baseline.editor.getMarkdown());
      expect(view.state.selection.eq(baseline.view.state.selection)).toBe(true);
    },
  );
});
