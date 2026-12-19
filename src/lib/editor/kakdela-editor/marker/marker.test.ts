import { commandsCtx, editorViewCtx } from "@milkdown/kit/core";
import { isMarkSelectedCommand } from "@milkdown/kit/preset/commonmark";
import { TextSelection } from "@milkdown/kit/prose/state";
import { afterEach, describe, expect, it } from "vitest";

import { KakDelaEditorBuilder } from "../core";
import { createEditorKeymap } from "../commands/shortcuts";
import { pressEditorKey, selectEditorText } from "@/test/editor-keyboard";
import { keymapRef, resolveKeymapShortcut } from "../utils/keyboard-shortcut";
import {
  markerSchema,
  toggleMarkerCommand,
} from ".";

const editors: KakDelaEditorBuilder[] = [];
const roots: HTMLElement[] = [];
const keymaps = new WeakMap<KakDelaEditorBuilder, ReturnType<typeof createEditorKeymap>>();

afterEach(async () => {
  await Promise.all(editors.splice(0).map((editor) => editor.destroy()));
  roots.splice(0).forEach((root) => root.remove());
});

async function createEditor(markdown: string, mac = false) {
  const root = document.createElement("div");
  document.body.append(root);
  roots.push(root);
  const editor = new KakDelaEditorBuilder({ root, defaultValue: markdown });
  const keymap = createEditorKeymap(mac);
  keymaps.set(editor, keymap);
  editor.editor.use(keymap);
  editors.push(editor);
  await editor.create();
  return editor;
}

describe("KakDela Editor marker", () => {
  it.each([false, true])("toggles through the keymap with selected text and stored marks (mac=%s)", async (mac) => {
    const editor = await createEditor("Alpha", mac);
    const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
    view.setProps({ handleScrollToSelection: () => true });
    selectEditorText(view, "Alpha", 0, 5);
    const selection = view.state.selection;
    expect(pressEditorKey(view.dom, mac, "h").defaultPrevented).toBe(true);
    expect(editor.getMarkdown()).toBe("==Alpha==\n");
    expect(view.state.selection.eq(selection)).toBe(true);
    const restored = await createEditor(editor.getMarkdown(), mac);
    expect(restored.getMarkdown()).toBe("==Alpha==\n");
    view.focus();
    expect(pressEditorKey(view.dom, mac, "h").defaultPrevented).toBe(true);
    expect(editor.getMarkdown()).toBe("Alpha\n");
    selectEditorText(view, "Alpha", 5);
    pressEditorKey(view.dom, mac, "h");
    expect(view.state.storedMarks?.some((mark) => mark.type.name === "marker")).toBe(true);
    pressEditorKey(view.dom, mac, "h");
    expect(view.state.storedMarks?.some((mark) => mark.type.name === "marker")).toBe(false);
    pressEditorKey(view.dom, mac, "h");
    view.dispatch(view.state.tr.insertText("X"));
    expect(editor.getMarkdown()).toBe("Alpha==X==\n");
    // Marker is non-inclusive, so typing at its edge uses the existing behavior.
    view.dispatch(view.state.tr.insertText("Y"));
    expect(editor.getMarkdown()).toBe("Alpha==X==Y\n");
    editor.editor.action((ctx) => {
      const keymap = keymaps.get(editor)!;
      expect(resolveKeymapShortcut(ctx, keymapRef(keymap.key, "ToggleMarker"))?.aria)
        .toBe(mac ? "Meta+Shift+H" : "Control+Shift+H");
    });
  });

  it.each([
    "Обычный ==выделенный== текст.",
    "**==жирный маркер==**",
    "*==курсивный маркер==*",
    "~~==зачёркнутый маркер==~~",
    "==текст с **жирным** фрагментом==",
    "==текст с *курсивным* и ~~зачёркнутым~~ фрагментами==",
    "==длинный фрагмент\nна нескольких строках==",
  ])("сохраняет Markdown round-trip для %s", async (markdown) => {
    const editor = await createEditor(markdown);

    expect(editor.getMarkdown()).toBe(`${markdown}\n`);
    expect(document.querySelector("mark")?.textContent).not.toBe("");
  });

  it("применяет и снимает mark с сохранением active state", async () => {
    const text = "Выделить";
    const editor = await createEditor(text);

    const state = editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      const commands = ctx.get(commandsCtx);
      view.dispatch(view.state.tr.setSelection(
        TextSelection.create(view.state.doc, 1, text.length + 1),
      ));

      expect(commands.call(toggleMarkerCommand.key)).toBe(true);
      const activeAfterApply = commands.call(
        isMarkSelectedCommand.key,
        markerSchema.type(ctx),
      );
      expect(commands.call(toggleMarkerCommand.key)).toBe(true);
      const activeAfterRemove = commands.call(
        isMarkSelectedCommand.key,
        markerSchema.type(ctx),
      );
      return { activeAfterApply, activeAfterRemove };
    });

    expect(state).toEqual({
      activeAfterApply: true,
      activeAfterRemove: false,
    });
    expect(editor.getMarkdown()).toBe(`${text}\n`);
  });

  it("не распространяет marker на текст, введённый после его границы", async () => {
    const highlighted = "Важно";
    const editor = await createEditor(`==${highlighted}==`);

    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      const position = highlighted.length + 1;
      const transaction = view.state.tr
        .setSelection(TextSelection.create(view.state.doc, position))
        .insertText(" рядом");
      view.dispatch(transaction);
    });

    expect(editor.getMarkdown()).toBe("==Важно== рядом\n");
  });

  it.each([
    ["==текст с **жирным** фрагментом==", "strong", "жирным"],
    ["==текст с *курсивным* фрагментом==", "emphasis", "курсивным"],
    ["==текст с ~~зачёркнутым~~ фрагментом==", "strike_through", "зачёркнутым"],
  ])("разбирает вложенный mark %s как совместимые ProseMirror marks", async (markdown, nestedMark, nestedText) => {
    const editor = await createEditor(markdown);

    const matchingTextMarks = editor.editor.action((ctx) => {
      const matches: string[][] = [];
      ctx.get(editorViewCtx).state.doc.descendants((node) => {
        if (!node.isText || !node.text?.includes(nestedText)) return;
        matches.push(node.marks.map((mark) => mark.type.name));
      });
      return matches;
    });

    expect(matchingTextMarks).toContainEqual(expect.arrayContaining(["marker", nestedMark]));
  });

  it("не превращает escaped delimiters и одиночный знак равенства в marker", async () => {
    const editor = await createEditor(String.raw`\==буквальный текст== и 2 + 2 = 4`);

    expect(document.querySelector("mark")).toBeNull();
    const serialized = editor.getMarkdown();
    expect(serialized).toContain("2 + 2 = 4");

    const reopened = await createEditor(serialized);
    expect(reopened.getMarkdown()).toBe(serialized);
    expect(document.querySelector("mark")).toBeNull();
  });
});
