import { setLanguage } from "@/i18n";
import { fireEvent, waitFor } from "@testing-library/dom";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { editorViewCtx } from "@milkdown/kit/core";
import { KakDelaEditorBuilder } from "../../core";
import { listItem } from "./index";
import { focusTaskMenuAfterMove } from "./tasks";
import { selectEditorText } from "@/test/editor-keyboard";

let editor: KakDelaEditorBuilder;
let root: HTMLElement;
beforeEach(() => {
  setLanguage("ru");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(async () => {
  await act(async () => editor?.destroy());
  root?.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  setLanguage("en");
});

async function click(target: Element) {
  const pointer = { pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0 };
  await act(async () => {
    fireEvent.pointerDown(target, pointer);
    if (fireEvent.mouseDown(target, { button: 0 }) && target instanceof HTMLButtonElement) target.focus();
    fireEvent.pointerUp(target, pointer);
    fireEvent.mouseUp(target, { button: 0 });
    fireEvent.click(target, { detail: 1 });
  });
}

it("mounts a journal with a previously queued move without replacing its Markdown", async () => {
  root = document.createElement("div");
  document.body.append(root);
  const ids = [crypto.randomUUID(), crypto.randomUUID()];
  const tasks = {
    sourceKind: "JOURNAL" as const,
    getBindings: () => ids.map((id, ordinal) => ({ id, ordinal })),
    onAction() {},
    getPendingMoveIds: () => new Set([ids[0]]),
    subscribePendingMoves: () => () => {},
  };
  const markdown = "* [ ] Parent\n  * [ ] Child\n";
  editor = new KakDelaEditorBuilder({ root, defaultValue: markdown, tasks });
  editor.addFeature(listItem, { tasks });
  await act(async () => {
    await editor.create();
  });
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  await waitFor(() =>
    expect(root.querySelector(`[data-task-id="${ids[0]}"]`)).toHaveAttribute("data-task-move", "pending"),
  );
  expect(root.textContent).toContain("Parent");
  expect(root.textContent).toContain("Child");
  expect(editor.getMarkdown()).toBe(markdown);
});

it("collapses a pending subtree without changing Markdown, bindings or another task's selection, and restores it on failure", async () => {
  root = document.createElement("div");
  document.body.append(root);
  const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  let pending = new Set<string>();
  const listeners = new Set<() => void>();
  const tasks = {
    sourceKind: "JOURNAL" as const,
    getBindings: () => ids.map((id, ordinal) => ({ id, ordinal })),
    onAction() {},
    getPendingMoveIds: () => pending,
    subscribePendingMoves(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  editor = new KakDelaEditorBuilder({ root, defaultValue: "- [ ] Parent\n  - [ ] Child\n- [ ] Next", tasks });
  editor.addFeature(listItem, { tasks });
  await act(async () => {
    await editor.create();
  });
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  selectEditorText(view, "Next", 2);
  const selection = view.state.selection;
  const before = view.state.doc;
  const markdown = editor.getMarkdown();
  const parent = root.querySelector<HTMLElement>(`[data-task-id="${ids[0]}"]`)!;
  await act(async () => {
    pending = new Set([ids[0]]);
    listeners.forEach((listener) => listener());
  });
  await waitFor(() => expect(parent).toHaveAttribute("data-task-move", "pending"));
  expect(parent).toHaveAttribute("aria-hidden", "true");
  expect(parent.inert).toBe(true);
  expect(parent.textContent).toContain("Child");
  expect(view.state.doc.eq(before)).toBe(true);
  expect(editor.getMarkdown()).toBe(markdown);
  expect(view.state.selection.eq(selection)).toBe(true);
  await waitFor(() => expect(root.querySelectorAll(".kakdela-task-menu-button")).toHaveLength(3));
  await act(async () => {
    expect(focusTaskMenuAfterMove(editor.editor, ids[0])).toBe(true);
  });
  expect(root.querySelector(`[data-task-id="${ids[2]}"] .kakdela-task-menu-button`)).toHaveFocus();
  await act(async () => {
    pending = new Set();
    listeners.forEach((listener) => listener());
  });
  expect(parent).not.toHaveAttribute("data-task-move");
  expect(parent.inert).toBe(false);
  expect(view.state.doc.eq(before)).toBe(true);
  expect(view.state.selection.eq(selection)).toBe(true);
  expect(editor.getMarkdown()).toBe(markdown);
  await act(async () => {
    await editor.destroy();
  });
  expect(listeners.size).toBe(0);
});

it("keeps an open task menu mounted during identity hydration and uses the current binding", async () => {
  root = document.createElement("div");
  document.body.append(root);
  const onAction = vi.fn();
  const tasks = { getBindings: () => [], onAction };
  editor = new KakDelaEditorBuilder({ root, defaultValue: "- [ ] Task", tasks });
  editor.addFeature(listItem, { tasks });
  await act(async () => {
    await editor.create();
  });
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  const trigger = await waitFor(() => {
    const button = root.querySelector<HTMLButtonElement>(".kakdela-task-menu-button");
    expect(button).not.toBeNull();
    return button!;
  });
  await click(trigger);
  const menu = await waitFor(() => {
    const element = document.querySelector(".kakdela-task-menu");
    expect(element).toBeVisible();
    return element!;
  });
  let position = 0;
  view.state.doc.descendants((node, pos) => {
    if (node.type.name === "list_item") position = pos;
  });
  const id = crypto.randomUUID();
  await act(async () => {
    view.dispatch(view.state.tr.setNodeAttribute(position, "taskId", id).setMeta("addToHistory", false));
  });
  expect(document.querySelector(".kakdela-task-menu")).toBe(menu);
  expect(trigger).toHaveAttribute("aria-expanded", "true");
  await click(
    [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent === "Отменить задачу",
    )!,
  );
  expect(onAction).toHaveBeenCalledWith("cancel", expect.objectContaining({ id }));
});

it("highlights only the nearest task across hover, focus, portalled menu and Escape", async () => {
  root = document.createElement("div");
  document.body.append(root);
  const tasks = { sourceKind: "JOURNAL" as const, getBindings: () => [], onAction() {} };
  editor = new KakDelaEditorBuilder({ root, defaultValue: "- [ ] Parent\n  - [ ] Child\n- [ ] Other", tasks });
  editor.addFeature(listItem, { tasks });
  await act(async () => {
    await editor.create();
  });
  await waitFor(() => {
    const result = root.querySelectorAll<HTMLButtonElement>(".kakdela-task-menu-button");
    expect(result).toHaveLength(3);
    return result;
  });
  const row = [...root.querySelectorAll(".content-dom > p")]
    .find((element) => element.textContent === "Child")!
    .closest(".list-item")!;
  const child = row.querySelector<HTMLButtonElement>(":scope > .kakdela-task-menu-host .kakdela-task-menu-button")!;
  expect(child).toHaveAccessibleDescription("Child");
  fireEvent.pointerOver(child);
  expect(row).toHaveAttribute("data-task-menu-active");
  expect(root.querySelectorAll("[data-task-menu-active]")).toHaveLength(1);
  fireEvent.pointerOut(child);
  expect(row).not.toHaveAttribute("data-task-menu-active");
  fireEvent.focusIn(child);
  expect(row).toHaveAttribute("data-task-menu-active");
  fireEvent.focusOut(child);
  expect(row).not.toHaveAttribute("data-task-menu-active");
  await click(child);
  await waitFor(() => expect(document.querySelector(".kakdela-task-menu")).toBeVisible());
  fireEvent.pointerOut(child);
  fireEvent.focusOut(child);
  expect(row).toHaveAttribute("data-task-menu-active");
  expect(root.querySelectorAll("[data-task-menu-active]")).toHaveLength(1);
  expect(document.querySelector(".kakdela-task-menu")?.textContent).toContain("Перенести");
  await act(async () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }));
  // Closing restores focus to the trigger, so highlighting remains until blur.
  await waitFor(() => expect(document.querySelector(".kakdela-task-menu")).not.toBeInTheDocument());
  fireEvent.focusOut(child);
  fireEvent.pointerOut(child);
  expect(root.querySelectorAll("[data-task-menu-active]")).toHaveLength(0);
});

it.each(["editor", "outside"])(
  "clears the task highlight after the first outside pointer dismissal in %s",
  async (target) => {
    root = document.createElement("div");
    document.body.append(root);
    const tasks = { getBindings: () => [], onAction() {} };
    editor = new KakDelaEditorBuilder({ root, defaultValue: "- [ ] Parent\n  - [ ] Child\n\nAfter", tasks });
    editor.addFeature(listItem, { tasks });
    await act(async () => {
      await editor.create();
    });
    const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
    vi.spyOn(view, "posAtCoords").mockReturnValue(null);
    const row = [...root.querySelectorAll(".content-dom > p")]
      .find((element) => element.textContent === "Child")!
      .closest(".list-item")!;
    const trigger = await waitFor(() => {
      const button = row.querySelector<HTMLButtonElement>(":scope > .kakdela-task-menu-host .kakdela-task-menu-button");
      expect(button).not.toBeNull();
      return button!;
    });
    // Real modal dropdowns disable background hit targets. The browser still
    // delivers the outside pointer event to dismiss them; emulate that here.
    await click(trigger);
    await waitFor(() => expect(document.querySelector(".kakdela-task-menu")).toBeVisible());
    const outside = document.createElement("div");
    outside.textContent = "Outside editor";
    root.append(outside);
    const paragraph = [...root.querySelectorAll(".ProseMirror p")].find((element) => element.textContent === "After")!;
    await click(target === "editor" ? paragraph : outside);
    await waitFor(() => expect(document.querySelector(".kakdela-task-menu")).not.toBeInTheDocument());
    expect(root.querySelectorAll("[data-task-menu-active]")).toHaveLength(0);
    expect(trigger).not.toHaveFocus();
    // A genuine keyboard focus still highlights this task after dismissal.
    await act(async () => {
      trigger.focus();
    });
    expect(row).toHaveAttribute("data-task-menu-active");
  },
);
