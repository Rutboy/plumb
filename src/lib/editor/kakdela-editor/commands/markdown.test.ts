import { editorViewCtx, parserCtx } from "@milkdown/kit/core";
import { EditorState, Plugin, TextSelection } from "@milkdown/kit/prose/state";
import { undo, redo, undoDepth } from "@milkdown/kit/prose/history";
import { afterEach, describe, expect, it, vi } from "vitest";
import { observeMarkdown } from "@/test/markdown-observer";
import { KakDelaEditorBuilder } from "../core";
import { createMarkdownCommands } from "./markdown";

const editors: KakDelaEditorBuilder[] = [];
afterEach(async () => {
  await Promise.all(editors.splice(0).map((editor) => editor.destroy()));
  document.body.replaceChildren();
});
async function setup(markdown: string) {
  const root = document.createElement("div");
  document.body.append(root);
  const editor = new KakDelaEditorBuilder({ root, defaultValue: markdown });
  const commands = createMarkdownCommands();
  editor.editor.use(commands.plugin);
  const onChange = vi.fn();
  editor.editor.use(observeMarkdown(onChange));
  editors.push(editor);
  await editor.create();
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  view.setProps({ handleScrollToSelection: () => true });
  return { editor, view, control: commands.control(editor.editor), onChange };
}
describe("Markdown application commands", () => {
  it("discards a bookmark when a destructive document reset creates a new editor state", async () => {
    const { editor, view, control } = await setup("Old start\n\nOld end");
    view.focus();
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));
    control.captureSelection();
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();
    const doc = editor.editor.action((ctx) => ctx.get(parserCtx)("Fresh start\n\nFresh end"));
    view.updateState(EditorState.create({ schema: view.state.schema, doc, plugins: view.state.plugins }));
    control.captureSelection();
    control.applyMarkdown("Last", "insert");
    expect(editor.getMarkdown().indexOf("Fresh end")).toBeLessThan(editor.getMarkdown().indexOf("Last"));
  });
  it("reports accepted changes even when a feature appends a normalizing transaction", async () => {
    const { view, control } = await setup("Old");
    const normalize = new Plugin({
      appendTransaction(transactions, _old, state) {
        if (!transactions.some((tr) => tr.docChanged) || transactions.some((tr) => tr.getMeta("normalized")))
          return null;
        return state.tr.insertText("!", 1).setMeta("normalized", true);
      },
    });
    view.updateState(view.state.reconfigure({ plugins: [...view.state.plugins, normalize] }));
    expect(control.applyMarkdown("New", "replace")).toBe(true);
    expect(view.state.doc.textContent).toBe("!New");
  });
  it("reports rejection when another active editor operation blocks document changes", async () => {
    const { view, control } = await setup("Keep");
    view.updateState(
      view.state.reconfigure({
        plugins: [...view.state.plugins, new Plugin({ filterTransaction: (tr) => !tr.docChanged })],
      }),
    );
    expect(control.applyMarkdown("New", "replace")).toBe(false);
    expect(view.state.doc.textContent).toBe("Keep");
  });
  it("emits the canonical change through the existing persistence listener", async () => {
    const { control, onChange } = await setup("Old");
    control.applyMarkdown("## Saved by autosave", "replace");
    await vi.waitFor(() => expect(onChange).toHaveBeenCalledWith(expect.stringContaining("## Saved by autosave")));
  });
  it.each(["", "   \n\n \t"])("recognizes empty Markdown %j", async (markdown) => {
    const { control } = await setup(markdown);
    expect(control.isEmpty()).toBe(true);
  });
  it("preserves formatted Markdown, replaces the document and supports one-step undo/redo", async () => {
    const { editor, view, control } = await setup("Old **text**");
    expect(control.isEmpty()).toBe(false);
    const before = view.state.doc;
    control.applyMarkdown("## Heading\n\n**Strong**\n\n- [ ] Task\n\n> Quote", "replace");
    expect(editor.getMarkdown()).toContain("## Heading");
    expect(editor.getMarkdown()).toContain("**Strong**");
    expect(editor.getMarkdown()).toContain("[ ] Task");
    expect(undoDepth(view.state)).toBe(1);
    undo(view.state, view.dispatch);
    expect(view.state.doc.eq(before)).toBe(true);
    redo(view.state, view.dispatch);
    expect(editor.getMarkdown()).toContain("Heading");
  });
  it("inserts at the saved selection after losing focus, preserving the selected text", async () => {
    const { editor, view, control } = await setup("Alpha\n\nOmega");
    view.focus();
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 6)));
    control.captureSelection();
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();
    control.applyMarkdown("## Middle", "insert");
    const text = editor.getMarkdown();
    expect(text.indexOf("Alpha")).toBeLessThan(text.indexOf("Middle"));
    expect(text.indexOf("Middle")).toBeLessThan(text.indexOf("Omega"));
    control.captureSelection();
    control.applyMarkdown("Second", "insert");
    expect(editor.getMarkdown()).toContain("Alpha");
    expect(editor.getMarkdown()).toContain("Second");
    undo(view.state, view.dispatch);
    expect(editor.getMarkdown()).not.toContain("Second");
    expect(editor.getMarkdown()).toContain("Middle");
    undo(view.state, view.dispatch);
    expect(editor.getMarkdown()).not.toContain("Middle");
  });
  it("falls back to the end and allows an empty replacement", async () => {
    const { editor, control } = await setup("Original");
    control.captureSelection();
    control.applyMarkdown("Last", "insert");
    expect(editor.getMarkdown().indexOf("Original")).toBeLessThan(editor.getMarkdown().indexOf("Last"));
    control.applyMarkdown("", "replace");
    expect(control.isEmpty()).toBe(true);
  });
});
