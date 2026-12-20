import { setLanguage } from "@/i18n";
import { commandsCtx, editorViewCtx, serializerCtx } from "@milkdown/kit/core";
import { redo, undo, undoDepth } from "@milkdown/kit/prose/history";
import { TextSelection } from "@milkdown/kit/prose/state";
import { waitFor, within } from "@testing-library/dom";
import { beforeEach, afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { KakDelaEditor } from "../../editor";
import {
  blockTransformLabels,
  runBlockTransform,
  getBlockTransformPreviewRanges,
  getBlockTransformTargets,
  transformCurrentBlockCommand,
  type BlockTransformType,
} from "../../commands/block";

// Preserve the language of the original KakDela UI assertions.
beforeEach(() => setLanguage("ru"));
afterEach(() => setLanguage("en"));

const editors: KakDelaEditor[] = [];
const roots: HTMLElement[] = [];
const fixtureTimeouts = vi.spyOn(globalThis, "setTimeout");
beforeAll(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: () => [new DOMRect(0, 0, 10, 18)],
  });
});
afterAll(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
afterEach(async () => {
  await Promise.all(editors.splice(0).map((editor) => editor.destroy()));
  // Milkdown 7.22.1 keeps resolved initialization timeouts alive. Cancel only
  // this test's owned callbacks after destroying its editors, before jsdom exits.
  for (const timeout of fixtureTimeouts.mock.results) {
    if (timeout.type === "return") clearTimeout(timeout.value);
  }
  fixtureTimeouts.mockClear();
  roots.splice(0).forEach((root) => root.remove());
});

async function createEditor(markdown: string) {
  const root = document.createElement("div");
  root.className = "kakdela-editor";
  roots.push(root);
  document.body.append(root);
  const editor = new KakDelaEditor({ root, initialValue: markdown, experience: "mobile" });
  editors.push(editor);
  await editor.create();
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  view.setProps({ handleScrollToSelection: () => true });
  const textPosition = (text: string) => {
    let position = -1;
    view.state.doc.descendants((node, pos) => {
      if (node.isTextblock && node.textContent === text) position = pos + 1;
    });
    if (position < 0) throw new Error(`Missing text: ${text}`);
    return position;
  };
  const select = (from: string, to?: string, reverse = false) => {
    const anchor = textPosition(from) + 1;
    const head = to ? textPosition(to) + to.length : anchor;
    view.focus();
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, reverse ? head : anchor, reverse ? anchor : head),
      ),
    );
  };
  return {
    editor,
    view,
    root,
    select,
    transform: (type: BlockTransformType) => editor.editor.action((ctx) => runBlockTransform(ctx, type)),
    markdown: () => editor.editor.action((ctx) => ctx.get(serializerCtx)(view.state.doc)),
    label: () => root.querySelector('.milkdown-top-bar [aria-label="Тип блока"]')!,
  };
}

function touch(button: HTMLButtonElement, phase: "pointerdown" | "pointerup") {
  const event = new PointerEvent(phase, {
    bubbles: true,
    cancelable: true,
    button: 0,
    pointerType: "touch",
    pointerId: 7,
    isPrimary: true,
    clientX: 20,
    clientY: 20,
  });
  button.dispatchEvent(event);
  return event;
}

const fixture =
  "1. Parent A\n   * Child A **bold** [link](https://example.com)\n     * [x] Grandchild A\n     * [ ] Grandchild B\n   * Child B\n2. Parent B\n\nOutside";

describe("mobile Top Bar shared block transforms", () => {
  it("uses Lucide controls and a portalled accessible block-type menu", async () => {
    const app = await createEditor("Text");
    expect(app.root.querySelector(".milkdown-top-bar .lucide-bold")).toBeInTheDocument();
    expect(app.root.querySelector(".milkdown-top-bar .lucide-chevron-down")).toBeInTheDocument();
    expect(app.root.querySelector(".milkdown-top-bar .milkdown-icon")).not.toBeInTheDocument();

    const trigger = app.label() as HTMLButtonElement;
    touch(trigger, "pointerdown");
    touch(trigger, "pointerup");

    const menu = await waitFor(() => {
      const element = document.body.querySelector<HTMLElement>('.top-bar-heading-dropdown[role="menu"]');
      expect(element).toBeInTheDocument();
      return element!;
    });
    const options = within(menu).getAllByRole("menuitemradio");
    expect(options).toHaveLength(9);
    expect(options[0]).toHaveAttribute("aria-checked", "true");
    expect(options[0]?.querySelector(".lucide-pilcrow")).toBeInTheDocument();
    expect(options[4]?.querySelector(".lucide-quote")).toBeInTheDocument();
    expect(menu.style.position).toBe("");
    expect(menu.style.width).toBe("184px");
    expect(menu.style.maxHeight).toBe("240px");
  });

  it("ED-08 converts selected paragraphs to tasks through the touch selector in one undo", async () => {
    const app = await createEditor("Alpha **bold**\n\nBeta\n\nOutside");
    app.select("Alpha bold", "Beta");
    const before = app.view.state.doc;
    touch(app.label() as HTMLButtonElement, "pointerdown");
    touch(app.label() as HTMLButtonElement, "pointerup");
    const option = await waitFor(() => within(document.body).getByRole("menuitemradio", { name: "Список задач" }));
    touch(option as HTMLButtonElement, "pointerdown");
    touch(option as HTMLButtonElement, "pointerup");
    await waitFor(() => expect(app.view.state.doc.firstChild?.type.name).toBe("bullet_list"));
    expect(app.view.state.doc.firstChild?.childCount).toBe(2);
    expect(app.view.state.doc.lastChild?.textContent).toBe("Outside");
    expect(app.markdown()).toContain("[ ] Alpha **bold**");
    expect(app.markdown()).toContain("[ ] Beta");
    const restored = await createEditor(app.markdown());
    expect(restored.markdown()).toBe(app.markdown());
    undo(app.view.state, app.view.dispatch);
    expect(app.view.state.doc.eq(before)).toBe(true);
  });

  it.each([4, 5, 6])("ED-09 converts imported H%s with formatting and history", async (level) => {
    const app = await createEditor(`${"#".repeat(level)} Deep **bold**`);
    app.select("Deep bold");
    const before = app.view.state.doc;
    expect(app.transform("paragraph")).toBe(true);
    expect(app.view.state.doc.firstChild?.type.name).toBe("paragraph");
    expect(app.markdown()).toMatch(/^Deep \*\*bold\*\*/);
    undo(app.view.state, app.view.dispatch);
    expect(app.view.state.doc.eq(before)).toBe(true);
    app.transform("heading-2");
    expect(app.markdown()).toMatch(/^## Deep \*\*bold\*\*/);
    const restored = await createEditor(app.markdown());
    expect(restored.view.state.doc.firstChild?.attrs.level).toBe(2);
  });

  it("updates the accessible label and icon for the nearest list at every caret depth", async () => {
    const app = await createEditor(fixture);
    for (const [text, type] of [
      ["Parent A", "ordered-list"],
      ["Child B", "bullet-list"],
      ["Grandchild A", "task-list"],
      ["Child A bold link", "bullet-list"],
      ["Parent B", "ordered-list"],
    ] as const) {
      app.select(text);
      await waitFor(() => expect(app.label()).toHaveTextContent(blockTransformLabels[type]));
      expect(app.label()).toHaveAttribute("title", `Тип блока: ${blockTransformLabels[type]}`);
    }
  });

  it.each([
    ["Parent B", "ordered-list", "task-list"],
    ["Child A bold link", "bullet-list", "ordered-list"],
    ["Child B", "bullet-list", "task-list"],
    ["Grandchild A", "task-list", "ordered-list"],
    ["Grandchild B", "task-list", "bullet-list"],
  ] as const)(
    "shared transform at %s: %s → %s preserves ancestors, descendants, caret and one-step history",
    async (text, source, target) => {
      const app = await createEditor(fixture);
      app.select(text);
      await waitFor(() => expect(app.label()).toHaveTextContent(blockTransformLabels[source]));
      const before = app.view.state;
      const block = app.editor.editor.action((ctx) => getBlockTransformTargets(ctx, before)![0]!);
      expect(app.view.state.selection.eq(before.selection)).toBe(true);
      expect(app.view.hasFocus()).toBe(true);
      app.transform(target);
      await waitFor(() => expect(app.label()).toHaveTextContent(blockTransformLabels[target]));
      const after = app.view.state;
      expect(after.selection.eq(before.selection)).toBe(true);
      expect(app.view.hasFocus()).toBe(true);
      const changed = after.doc.nodeAt(block.pos)!;
      expect(changed.childCount).toBe(block.node.childCount);
      changed.forEach((item, _offset, index) => {
        expect(item.content.eq(block.node.child(index).content)).toBe(true);
        expect(item.attrs.checked).toBe(target === "task-list" ? false : null);
      });
      const $pos = before.doc.resolve(block.pos);
      for (let depth = 1; depth <= $pos.depth; depth++) {
        expect(after.doc.resolve(block.pos).node(depth).type).toBe($pos.node(depth).type);
        expect(after.doc.resolve(block.pos).node(depth).attrs).toEqual($pos.node(depth).attrs);
      }
      after.doc.check();
      expect(undoDepth(after)).toBe(undoDepth(before) + 1);
      expect(undo(after, app.view.dispatch)).toBe(true);
      expect(app.view.state.doc.eq(before.doc)).toBe(true);
      expect(app.view.state.selection.eq(before.selection)).toBe(true);
      expect(redo(app.view.state, app.view.dispatch)).toBe(true);
      expect(app.view.state.doc.eq(after.doc)).toBe(true);
      const markdown = app.markdown();
      expect(markdown).toContain("**bold** [link](https://example.com)");
      const restored = await createEditor(markdown);
      expect(restored.markdown()).toBe(markdown);
    },
  );

  it.each([false, true])("mixed multi-level selection has no parent/first-item label (reverse=%s)", async (reverse) => {
    const app = await createEditor(fixture);
    app.select("Parent A", "Parent B", reverse);
    await waitFor(() => expect(app.label()).toHaveTextContent(/^Тип блока$/));
    const before = app.view.state;
    app.transform("task-list");
    await waitFor(() => expect(app.label()).toHaveTextContent("Список задач"));
    const checks: unknown[] = [];
    app.view.state.doc.descendants((node) => {
      if (node.type.name === "list_item") checks.push(node.attrs.checked);
    });
    expect(checks).toEqual([false, false, true, false, false, false]);
    expect(app.view.state.selection.eq(before.selection)).toBe(true);
    expect(app.view.state.doc.lastChild!.textContent).toBe("Outside");
    const restored = await createEditor(app.markdown());
    expect(restored.markdown()).toBe(app.markdown());
  });

  it.each([false, true])(
    "selected item range keeps unselected siblings and matches desktop (reverse=%s)",
    async (reverse) => {
      const markdown = "1. Parent\n\n   3. Before\n   4. A **bold**\n   5. B\n   6. After\n2. Other";
      const app = await createEditor(markdown);
      app.select("A bold", "B", reverse);
      const before = app.view.state;
      const ranges = app.editor.editor.action((ctx) =>
        getBlockTransformPreviewRanges(getBlockTransformTargets(ctx, before)!),
      );
      expect(ranges.map((range) => before.doc.nodeAt(range.from)!.textContent)).toEqual(["A bold", "B"]);
      app.transform("task-list");
      await waitFor(() => expect(app.label()).toHaveTextContent("Список задач"));
      const children = app.view.state.doc.firstChild!.firstChild!.content.content.slice(1);
      expect(children.map((list) => list.type.name)).toEqual(["ordered_list", "bullet_list", "ordered_list"]);
      expect(children.map((list) => list.textContent)).toEqual(["Before", "A boldB", "After"]);
      expect(children.map((list) => list.attrs.order)).toEqual([3, undefined, 6]);
      expect(children[1]!.content.content.map((item) => item.attrs.checked)).toEqual([false, false]);
      expect(app.view.state.selection.$from.parent.textContent).toBe("A bold");
      expect(app.view.state.selection.$from.parentOffset).toBe(1);
      expect(app.view.state.selection.$to.parent.textContent).toBe("B");
      expect(app.view.state.selection.anchor > app.view.state.selection.head).toBe(reverse);
      const after = app.view.state;
      expect(undo(after, app.view.dispatch)).toBe(true);
      expect(app.view.state.doc.eq(before.doc)).toBe(true);
      expect(app.view.state.selection.eq(before.selection)).toBe(true);
      expect(redo(app.view.state, app.view.dispatch)).toBe(true);
      const desktop = await createEditor(markdown);
      desktop.select("A bold", "B", reverse);
      desktop.editor.editor.action((ctx) =>
        ctx.get(commandsCtx).call(transformCurrentBlockCommand.key, { type: "task-list", blockPosition: 0 }),
      );
      expect(desktop.markdown()).toBe(app.markdown());
      const restored = await createEditor(app.markdown());
      expect(restored.markdown()).toBe(app.markdown());
    },
  );

  it("keeps mixed task/plain selection neutral and sets bullet instead of toggling to paragraphs", async () => {
    const app = await createEditor("1. Parent\n   * [x] Done\n   * Plain\n   * [ ] Open\n2. Other");
    app.select("Done", "Open");
    await waitFor(() => expect(app.label()).toHaveTextContent(/^Тип блока$/));
    app.transform("bullet-list");
    await waitFor(() => expect(app.label()).toHaveTextContent("Маркированный список"));
    const list = app.view.state.doc.firstChild!.firstChild!.lastChild!;
    expect(list.type.name).toBe("bullet_list");
    expect(list.content.content.map((item) => item.attrs.checked)).toEqual([null, null, null]);
  });

  it.each([
    ["* Before\n* A\n* B\n* After", "task-list", [null, false, false, null]],
    ["* [x] Before\n* [x] A\n* [ ] B\n* [x] After", "ordered-list", [true, null, null, true]],
    ["* [x] Before\n* [x] A\n* [ ] B\n* [x] After", "bullet-list", [true, null, null, true]],
  ] as const)(
    "partial list: %s → %s preserves unselected checks through Markdown",
    async (markdown, target, checks) => {
      const app = await createEditor(markdown);
      app.select("A", "B");
      app.transform(target);
      const restored = await createEditor(app.markdown());
      const actual: unknown[] = [];
      restored.view.state.doc.descendants((node) => {
        if (node.type.name === "list_item") actual.push(node.attrs.checked);
      });
      expect(actual).toEqual(checks);
      expect(restored.markdown()).toBe(app.markdown());
    },
  );
});
