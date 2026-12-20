import { editorViewCtx, parserCtx } from "@milkdown/kit/core";
import { TextSelection } from "@milkdown/kit/prose/state";
import { afterEach, expect, it, vi } from "vitest";
import { observeMarkdown } from "@/test/markdown-observer";
import { KakDelaEditor, type KakDelaEditorConfig } from "../editor";

const editors: KakDelaEditor[] = [];

afterEach(async () => {
  await Promise.all(editors.splice(0).map((editor) => editor.destroy()));
  document.body.replaceChildren();
});

async function createEditor(markdown: string, options: Partial<KakDelaEditorConfig> = {}) {
  const root = document.body.appendChild(document.createElement("div"));
  const editor = new KakDelaEditor({ ...options, root, initialValue: markdown });
  editors.push(editor);
  await editor.create();
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  view.setProps({ handleScrollToSelection: () => true });
  return { editor, view };
}

it("keeps the automatic line after a terminal divider out of saved Markdown", async () => {
  const { editor, view } = await createEditor("Before\n\n<br />\n\n***");
  view.dispatch(view.state.tr.insertText("!", 7));
  expect(view.state.doc.lastChild?.type.name).toBe("paragraph");
  expect(editor.getMarkdown()).toBe("Before!\n\n<br />\n\n***\n");
});

it("round-trips an Enter break after bold text in a table cell", async () => {
  const { editor, view } = await createEditor("| Header |\n| --- |\n| **bold** |");
  let end = 0;
  view.state.doc.descendants((node, pos) => {
    if (node.type.name === "paragraph") end = pos + 1 + node.content.size;
  });
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end)));
  expect(
    view.someProp("handleKeyDown", (handler) => handler(view, new KeyboardEvent("keydown", { key: "Enter" }))),
  ).toBe(true);
  const markdown = editor.getMarkdown();
  const reopened = editor.editor.action((ctx) => ctx.get(parserCtx)(markdown));
  expect(reopened?.toJSON()).toEqual(view.state.doc.toJSON());
});

it("round-trips the canceled status of nested tasks", async () => {
  const { editor, view } = await createEditor("- [ ] Parent\n  - [x] Child\n    - [-] Grandchild");
  view.dispatch(view.state.tr.insertText("!", 4));
  const markdown = editor.getMarkdown();
  expect(markdown).toContain("[-] Grandchild");
  const reopened = editor.editor.action((ctx) => ctx.get(parserCtx)(markdown));
  expect(reopened?.toJSON()).toEqual(view.state.doc.toJSON());
});

it("keeps an unavailable binding private and restores its presentation without changing Markdown", async () => {
  const markdown = "[[Idea]] and [[2026-10-19]]";
  let unavailable = true;
  const changed = vi.fn();
  const { editor, view } = await createEditor(markdown, {
    connections: {
      search: async () => [],
      onActivate: vi.fn(),
      getBindings: () => [{ kind: "WIKI", ordinal: 0, targetId: "private-locator" }],
      isWikiTargetAvailable: () => !unavailable,
    },
    extensions: [observeMarkdown(changed)],
  });
  const resolved = () =>
    [...view.dom.querySelectorAll("[data-kakdela-wiki]")].map((link) => link.getAttribute("data-kakdela-resolved"));
  await expect.poll(resolved).toEqual(["false", "true"]);
  expect(view.dom.innerHTML).not.toContain("private-locator");
  unavailable = false;
  editor.connectionControl.refreshBindings();
  expect(resolved()).toEqual(["true", "true"]);
  expect(editor.getMarkdown().trimEnd()).toBe(markdown);
  expect(changed).not.toHaveBeenCalled();
});

it("keeps occurrence bindings out of Markdown while hydrating and editing the correct link", async () => {
  const authored = "[[Idea]] and [[Idea]]";
  const bindingsChanged = vi.fn();
  const markdownChanged = vi.fn();
  const { editor, view } = await createEditor(authored, {
    connections: {
      search: async () => [],
      onActivate: vi.fn(),
      getBindings: () => [{ kind: "WIKI", ordinal: 1, targetId: "first-target" }],
      onBindingsChange: bindingsChanged,
    },
    extensions: [observeMarkdown(markdownChanged)],
  });
  await expect.poll(() => view.dom.querySelectorAll('[data-kakdela-resolved="true"]').length).toBe(1);
  expect(markdownChanged).not.toHaveBeenCalled();
  expect(editor.connectionControl.bindWikiTarget(0, "Other", "wrong-target")).toBe(false);
  expect(editor.connectionControl.bindWikiTarget(0, "Idea", "second-target")).toBe(true);
  expect(bindingsChanged).toHaveBeenLastCalledWith([
    { kind: "WIKI", ordinal: 0, targetId: "second-target" },
    { kind: "WIKI", ordinal: 1, targetId: "first-target" },
  ]);
  expect(editor.getMarkdown().trimEnd()).toBe(authored);
  expect(markdownChanged).not.toHaveBeenCalled();

  const selection = TextSelection.create(view.state.doc, 1, authored.length + 1);
  const copied = view.serializeForClipboard(selection.content());
  expect(copied.dom.innerHTML).not.toMatch(/(?:first|second)-target/);
  expect(copied.text.trimEnd()).toBe(authored);
});
