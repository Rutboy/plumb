import { setLanguage } from "@/i18n";
import { editorViewCtx } from "@milkdown/kit/core";
import { undoDepth } from "@milkdown/kit/prose/history";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { waitFor } from "@testing-library/dom";
import { KakDelaEditorBuilder } from "./builder";
import { listItem } from "../feature/list-item";
import { table } from "../feature/table";
import { createTaskIdentityPlugin, editorTaskBindings } from "../feature/list-item/tasks";
import { createMarkdownPersistenceController, createReliableMarkdownListener } from "@/lib/editor/milkdown-reliability";
const editors: KakDelaEditorBuilder[] = [];
const fixtureTimeouts = vi.spyOn(globalThis, "setTimeout");
beforeEach(() => setLanguage("ru"));
afterAll(() => fixtureTimeouts.mockRestore());
afterEach(async () => {
  await Promise.all(editors.splice(0).map((editor) => editor.destroy()));
  // Milkdown keeps resolved initialization timers alive after destroy.
  for (const timeout of fixtureTimeouts.mock.results) {
    if (timeout.type === "return") clearTimeout(timeout.value);
  }
  fixtureTimeouts.mockClear();
  setLanguage("en");
  document.body.replaceChildren();
});
it("readonly transitions refresh existing checkbox controls without a document edit or remount", async () => {
  const root = document.createElement("div");
  document.body.append(root);
  const id = "10000000-0000-4000-8000-000000000001";
  const onDirty = vi.fn(),
    onChange = vi.fn();
  const tasks = {
    sourceKind: "JOURNAL" as const,
    getBindings: () => [{ id, ordinal: 0 }],
    hasAuthoritativeBindings: () => true,
    onAction: vi.fn(),
  };
  const markdown = "- [ ] Keep identity\n\n| A | B |\n| --- | --- |\n| 1 | 2 |";
  const editor = new KakDelaEditorBuilder({ root, defaultValue: markdown, tasks });
  editors.push(editor);
  editor.addFeature(listItem, { tasks });
  editor.addFeature(table);
  editor.editor.use([
    createTaskIdentityPlugin(tasks),
    createReliableMarkdownListener(createMarkdownPersistenceController(markdown), () => ({ onDirty, onChange })),
  ]);
  editor.setReadonly(true);
  await editor.create();
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  const originalDOM = view.dom,
    originalDoc = view.state.doc,
    originalMarkdown = editor.getMarkdown();
  const originalBindings = editorTaskBindings(view.state.doc);
  const originalHistory = undoDepth(view.state);
  const originalTableBody = root.querySelector("tbody");
  onDirty.mockClear();
  onChange.mockClear();
  expect(root.querySelector('[aria-label="Выполнить задачу"]')).toHaveAttribute("aria-disabled", "true");
  expect(root.querySelector('[aria-label="Действия задачи"]')).toBeNull();
  expect(root.querySelector(".milkdown-table-block")).toHaveClass("readonly");
  editor.setReadonly(false);
  await waitFor(() => expect(root.querySelector('[aria-label="Действия задачи"]')).not.toBeNull());
  expect(root.querySelector('[aria-label="Выполнить задачу"]')).toHaveAttribute("aria-disabled", "false");
  expect(root.querySelector(".milkdown-table-block")).not.toHaveClass("readonly");
  editor.setReadonly(true);
  await waitFor(() => expect(root.querySelector('[aria-label="Действия задачи"]')).toBeNull());
  expect(root.querySelector(".milkdown-table-block")).toHaveClass("readonly");
  expect(root.querySelector("tbody")).toBe(originalTableBody);
  expect(view.dom).toBe(originalDOM);
  expect(view.state.doc).toBe(originalDoc);
  expect(editor.getMarkdown()).toBe(originalMarkdown);
  expect(editorTaskBindings(view.state.doc)).toEqual(originalBindings);
  expect(undoDepth(view.state)).toBe(originalHistory);
  expect(onDirty).not.toHaveBeenCalled();
  expect(onChange).not.toHaveBeenCalled();
});
