import { commandsCtx, editorViewCtx } from "@milkdown/kit/core";
import { paragraphSchema } from "@milkdown/kit/preset/commonmark";
import { NodeSelection, TextSelection } from "@milkdown/kit/prose/state";
import { redo, undo, undoDepth } from "@milkdown/kit/prose/history";
import type { EditorView } from "@milkdown/kit/prose/view";
import { afterEach, describe, expect, it } from "vitest";

import { KakDelaEditorBuilder } from "../core";
import {
  canRunBlockTransform,
  getBlockTransformContextAtPosition,
  getBlockTransformTargets,
  transformCurrentBlockCommand,
} from "./block";
import { blockTransformPreview, blockTransformPreviewKey } from "../feature/block-edit/transform-preview";
import { createEditorKeymap } from "./shortcuts";
import { moveCurrentBlockCommand } from "./move-block";
import { pressEditorKey, selectEditorText } from "@/test/editor-keyboard";
import { getBlockHandlePosition } from "./block-position";
import { getBlockTarget } from "./block-target";
import { prepareBlockMenuTarget } from "../feature/block-edit/menu/prepare";

const editors: KakDelaEditorBuilder[] = [];
const roots: HTMLElement[] = [];

afterEach(async () => {
  await Promise.all(editors.splice(0).map((editor) => editor.destroy()));
  roots.splice(0).forEach((root) => root.remove());
});

async function createEditor(markdown: string, mac = false) {
  const root = document.createElement("div");
  document.body.append(root);
  roots.push(root);
  const editor = new KakDelaEditorBuilder({ root, defaultValue: markdown });
  editor.editor.use(transformCurrentBlockCommand);
  editor.editor.use([moveCurrentBlockCommand, ...createEditorKeymap(mac)]);
  editor.editor.use(blockTransformPreview);
  editors.push(editor);
  await editor.create();
  // jsdom has no text layout; scrolling/geometry are covered in Playwright.
  editor.editor.action((ctx) => ctx.get(editorViewCtx).setProps({ handleScrollToSelection: () => true }));
  return editor;
}

function textBlocks(view: EditorView) {
  const blocks: { pos: number; text: string }[] = [];
  view.state.doc.descendants((node, pos) => {
    if (node.isTextblock) blocks.push({ pos: pos + 1, text: node.textContent });
  });
  return blocks;
}

function selectAllText(view: EditorView) {
  const blocks = textBlocks(view);
  view.dispatch(
    view.state.tr.setSelection(
      TextSelection.create(view.state.doc, blocks[0]!.pos, blocks.at(-1)!.pos + blocks.at(-1)!.text.length),
    ),
  );
}

describe("KakDela Editor block commands", () => {
  describe.each([false, true])("keyboard (mac=%s)", (mac) => {
    it.each([
      [1, "# Alpha\n"],
      [2, "## Alpha\n"],
      [3, "### Alpha\n"],
      [4, "* [ ] Alpha\n"],
      [5, "* Alpha\n"],
      [6, "1. Alpha\n"],
    ])("transforms using digit %s and toggles back like the UI", async (digit, expected) => {
      const editor = await createEditor("Alpha", mac);
      const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
      selectEditorText(view, "Alpha", 2);
      const before = view.state;
      expect(pressEditorKey(view.dom, mac, String(digit), true).defaultPrevented).toBe(true);
      expect(editor.getMarkdown()).toBe(expected);
      expect(view.state.selection.$head.parentOffset).toBe(2);
      const restored = await createEditor(editor.getMarkdown(), mac);
      expect(restored.getMarkdown()).toBe(expected);
      expect(undo(view.state, view.dispatch)).toBe(true);
      expect(view.state.doc.eq(before.doc)).toBe(true);
      expect(redo(view.state, view.dispatch)).toBe(true);
      view.focus();
      pressEditorKey(view.dom, mac, String(digit), true);
      expect(editor.getMarkdown()).toBe("Alpha\n");
    });

    it.each([1, 2, 3, 4, 5, 6])("digit %s preserves multi-block selection and text", async (digit) => {
      const editor = await createEditor("Alpha\n\nBeta", mac);
      const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
      selectAllText(view);
      view.focus();
      expect(pressEditorKey(view.dom, mac, String(digit), true).defaultPrevented).toBe(true);
      expect(textBlocks(view).map(({ text }) => text)).toEqual(["Alpha", "Beta"]);
      expect(view.state.selection.$anchor.parent.textContent).toBe("Alpha");
      expect(view.state.selection.$head.parent.textContent).toBe("Beta");
      const expected =
        digit <= 3
          ? `${"#".repeat(digit)} Alpha\n\n${"#".repeat(digit)} Beta\n`
          : digit === 4
            ? "* [ ] Alpha\n* [ ] Beta\n"
            : digit === 5
              ? "* Alpha\n* Beta\n"
              : "1. Alpha\n2. Beta\n";
      expect(editor.getMarkdown()).toBe(expected);
    });

    it.each([
      ["Before\n\nAlpha\n\nAfter", "Before\n\nAfter\n\nAlpha\n", "Before\n\nAlpha\n\nAfter\n", "After"],
      ["Before\n\n# Alpha\n\nAfter", "# Alpha\n\nBefore\n\nAfter\n", "Before\n\n# Alpha\n\nAfter\n", "Alpha"],
      ["* Before\n* Alpha\n* After", "* Alpha\n* Before\n* After\n", "* Before\n* Alpha\n* After\n", "Alpha"],
      ["3. Before\n4. Alpha\n5. After", "3. Alpha\n4. Before\n5. After\n", "3. Before\n4. Alpha\n5. After\n", "Alpha"],
      [
        "* [ ] Before\n* [x] Alpha\n* [ ] After",
        "* [x] Alpha\n* [ ] Before\n* [ ] After\n",
        "* [ ] Before\n* [x] Alpha\n* [ ] After\n",
        "Alpha",
      ],
      [
        "Before\n\n> Alpha\n>\n> Beta\n\nAfter",
        "> Alpha\n>\n> Beta\n\nBefore\n\nAfter\n",
        "Before\n\n> Alpha\n>\n> Beta\n\nAfter\n",
        "Alpha",
      ],
      [
        "Before\n\n> [!note]\n> Alpha\n>\n> Beta\n\nAfter",
        "> [!note]\n> Alpha\n>\n> Beta\n\nBefore\n\nAfter\n",
        "Before\n\n> [!note]\n> Alpha\n>\n> Beta\n\nAfter\n",
        "Alpha",
      ],
    ])("moves logical blocks with exact content, selection and history: %s", async (markdown, up, down, active) => {
      const editor = await createEditor(markdown, mac);
      const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
      selectEditorText(view, active, 1, 2);
      const before = view.state;
      expect(pressEditorKey(view.dom, mac, "ArrowUp").defaultPrevented).toBe(true);
      expect(editor.getMarkdown()).toBe(up);
      expect(view.state.selection.$anchor.parent.textContent).toBe(active);
      expect(view.state.selection.$anchor.parentOffset).toBe(1);
      expect(view.state.selection.$head.parentOffset).toBe(3);
      view.state.doc.check();
      expect(undo(view.state, view.dispatch)).toBe(true);
      expect(view.state.doc.eq(before.doc)).toBe(true);
      expect(view.state.selection.eq(before.selection)).toBe(true);
      expect(redo(view.state, view.dispatch)).toBe(true);
      expect(editor.getMarkdown()).toBe(up);
      expect(pressEditorKey(view.dom, mac, "ArrowDown").defaultPrevented).toBe(true);
      expect(editor.getMarkdown()).toBe(down);
      view.state.doc.descendants((node) => {
        if (node.type.name === "ordered_list")
          node.forEach((item, _offset, index) => {
            expect(item.attrs.label).toBe(`${Number(node.attrs.order) + index}.`);
          });
      });
      const restored = await createEditor(editor.getMarkdown(), mac);
      expect(restored.getMarkdown()).toBe(down);
    });

    it("moves a nested item with its children without escaping the parent list", async () => {
      const editor = await createEditor("* Parent\n  * Before\n  * Alpha\n    * Child\n* Outside", mac);
      const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
      selectEditorText(view, "Alpha", 2);
      pressEditorKey(view.dom, mac, "ArrowUp");
      expect(textBlocks(view).map(({ text }) => text)).toEqual(["Parent", "Alpha", "Child", "Before", "Outside"]);
      const after = view.state;
      pressEditorKey(view.dom, mac, "ArrowUp");
      expect(view.state.doc.eq(after.doc)).toBe(true);
      expect(view.state.selection.eq(after.selection)).toBe(true);
      view.state.doc.check();
    });

    it("moves an explicitly selected list as a whole", async () => {
      const editor = await createEditor("Before\n\n* Alpha\n* Beta\n\nAfter", mac);
      const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
      view.dispatch(
        view.state.tr.setSelection(NodeSelection.create(view.state.doc, view.state.doc.firstChild!.nodeSize)),
      );
      view.focus();
      pressEditorKey(view.dom, mac, "ArrowUp");
      expect(view.state.doc.firstChild!.type.name).toBe("bullet_list");
      expect(view.state.selection).toBeInstanceOf(NodeSelection);
      expect(view.state.selection.from).toBe(0);
    });

    it.each(["Alpha", "* Alpha", "> Alpha", "> [!note]\n> Alpha", "| Alpha |\n| --- |\n| Beta |"])(
      "safe no-op at boundaries and in tables: %s",
      async (markdown) => {
        const editor = await createEditor(markdown, mac);
        const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
        selectEditorText(view, "Alpha", 1);
        const before = view.state;
        for (const key of ["ArrowUp", "ArrowDown"]) {
          expect(pressEditorKey(view.dom, mac, key).defaultPrevented).toBe(true);
          expect(view.state.doc.eq(before.doc)).toBe(true);
          expect(view.state.selection.eq(before.selection)).toBe(true);
        }
        expect(undoDepth(view.state)).toBe(undoDepth(before));
      },
    );

    it("moves a backward text range with one Undo and leaves the next untouched block outside", async () => {
      const editor = await createEditor("Before\n\nAlpha\n\nBeta\n\nAfter", mac);
      const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
      const [, alpha, beta, after] = textBlocks(view);
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, after.pos, alpha.pos + 2)));
      view.focus();
      const before = view.state;
      expect(pressEditorKey(view.dom, mac, "ArrowUp").defaultPrevented).toBe(true);
      expect(textBlocks(view).map(({ text }) => text)).toEqual(["Alpha", "Beta", "Before", "After"]);
      expect(view.state.selection.anchor).toBe(beta.pos + beta.text.length - before.doc.child(0).nodeSize);
      expect(view.state.selection.head).toBe(alpha.pos + 2 - before.doc.child(0).nodeSize);
      expect(undo(view.state, view.dispatch)).toBe(true);
      expect(view.state.doc.eq(before.doc)).toBe(true);
      expect(view.state.selection.eq(before.selection)).toBe(true);
      expect(redo(view.state, view.dispatch)).toBe(true);
      expect(editor.getMarkdown()).toBe("Alpha\n\nBeta\n\nBefore\n\nAfter\n");
    });

    it("isolates each move from typing before and after it", async () => {
      const editor = await createEditor("Before\n\nAlpha\n\nAfter", mac);
      const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
      selectEditorText(view, "Alpha", 2);
      view.dispatch(view.state.tr.insertText("1"));
      view.focus();
      pressEditorKey(view.dom, mac, "ArrowUp");
      view.dispatch(view.state.tr.insertText("2"));
      expect(editor.getMarkdown()).toBe("Al12pha\n\nBefore\n\nAfter\n");
      expect(undo(view.state, view.dispatch)).toBe(true);
      expect(editor.getMarkdown()).toBe("Al1pha\n\nBefore\n\nAfter\n");
      expect(undo(view.state, view.dispatch)).toBe(true);
      expect(editor.getMarkdown()).toBe("Before\n\nAl1pha\n\nAfter\n");
    });

    it("reorders a group of ordered siblings starting at five and preserves the nested numbering", async () => {
      const editor = await createEditor("5. First\n6. Alpha\n\n   3. Child A\n   4. Child B\n7. Beta\n8. Last", mac);
      const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
      const text = textBlocks(view);
      const alpha = text.find((block) => block.text === "Alpha")!;
      const beta = text.find((block) => block.text === "Beta")!;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, beta.pos + 2, alpha.pos + 1)));
      const before = view.state;
      view.focus();
      pressEditorKey(view.dom, mac, "ArrowUp");
      const list = view.state.doc.firstChild!;
      expect(list.attrs.order).toBe(5);
      expect(list.content.content.map((item) => item.firstChild?.textContent)).toEqual([
        "Alpha",
        "Beta",
        "First",
        "Last",
      ]);
      expect(list.content.content.map((item) => item.attrs.label)).toEqual(["5.", "6.", "7.", "8."]);
      const nested = list.firstChild?.lastChild;
      expect(nested?.attrs.order).toBe(3);
      expect(nested?.content.content.map((item) => item.textContent)).toEqual(["Child A", "Child B"]);
      expect(view.state.selection.$anchor.parent.textContent).toBe("Beta");
      expect(view.state.selection.$head.parent.textContent).toBe("Alpha");
      expect(undo(view.state, view.dispatch)).toBe(true);
      expect(view.state.doc.eq(before.doc)).toBe(true);
    });

    it("keeps all bindings local to the focused editable surface", async () => {
      const editor = await createEditor("Alpha", mac);
      const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
      selectEditorText(view, "Alpha");
      const outside = document.createElement("input");
      roots.push(outside);
      document.body.append(outside);
      outside.focus();
      for (const key of ["1", "2", "3", "4", "5", "6", "h", "Enter", "ArrowUp", "ArrowDown"]) {
        expect(pressEditorKey(outside, mac, key, /^\d$/.test(key)).defaultPrevented).toBe(false);
      }
      expect(editor.getMarkdown()).toBe("Alpha\n");
      view.focus();
      editor.setReadonly(true);
      for (const key of ["1", "4", "h", "Enter", "ArrowUp", "ArrowDown"]) {
        expect(pressEditorKey(view.dom, mac, key, /^\d$/.test(key)).defaultPrevented).toBe(false);
      }
      expect(editor.getMarkdown()).toBe("Alpha\n");
    });
  });

  it("round-trips footnotes, reference definitions and code after a group move", async () => {
    const editor = await createEditor(
      "Before\n\n## Section\n\n[Reference][r] and a footnote[^f].\n\n```txt\ncode\n```\n\nAfter\n\n[r]: https://example.invalid/reference\n\n[^f]: Footnote text",
    );
    const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
    const [, heading, , code] = textBlocks(view);
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, heading.pos, code.pos + 2)));
    view.focus();
    pressEditorKey(view.dom, false, "ArrowDown");
    const moved = editor.getMarkdown();
    expect(moved).toMatch(/^Before\s+After\s+## Section/);
    expect(moved).toContain("[r]: https://example.invalid/reference");
    expect(moved).toContain("[^f]: Footnote text");
    expect(moved).toContain("```txt\ncode\n```");
    const reopened = await createEditor(moved);
    expect(reopened.getMarkdown()).toBe(moved);
  });

  it("keeps the native endpoint beyond a moved divider at document end", async () => {
    const editor = await createEditor("Alpha\n\n---\n\nBeta");
    const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
    const [alpha, beta] = textBlocks(view);
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, beta.pos, alpha.pos + 2)));
    view.focus();
    pressEditorKey(view.dom, false, "ArrowDown");
    expect(view.state.doc.child(2).type.name).toBe("hr");
    expect(view.state.selection.$anchor.pos).toBe(view.state.doc.content.size - 1);
    expect(view.state.selection.$head.parent.textContent).toBe("Alpha");
    expect(editor.getMarkdown().trimEnd()).toBe("Beta\n\nAlpha\n\n***");
  });

  it.each([
    ["ordered-list", "ordered_list", /^1\. A\n2\. B\n3\. C\n4\. D\n?$/],
    ["bullet-list", "bullet_list", /^[-*+] A\n[-*+] B\n[-*+] C\n[-*+] D\n?$/],
    ["task-list", "bullet_list", /^[-*+] \[ \] A\n[-*+] \[ \] B\n[-*+] \[ \] C\n[-*+] \[ \] D\n?$/],
  ] as const)(
    "four paragraphs → one %s, overriding the desktop anchor, with one Undo",
    async (type, nodeType, markdown) => {
      const editor = await createEditor("A\n\nB\n\nC\n\nD");
      editor.editor.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        selectAllText(view);
        const before = view.state;
        const anchor = before.doc.child(0).nodeSize + before.doc.child(1).nodeSize;
        const targets = getBlockTransformTargets(ctx, before, anchor)!;
        expect(targets).toHaveLength(4);
        view.dispatch(
          view.state.tr.setMeta(
            blockTransformPreviewKey,
            targets.map(({ pos, node }) => ({ from: pos, to: pos + node.nodeSize })),
          ),
        );
        expect(blockTransformPreviewKey.getState(view.state)!.find()).toHaveLength(4);
        expect(ctx.get(commandsCtx).call(transformCurrentBlockCommand.key, { type, blockPosition: anchor })).toBe(true);
        expect(view.state.doc.childCount).toBe(1);
        expect(view.state.doc.firstChild!.type.name).toBe(nodeType);
        expect(view.state.doc.firstChild!.childCount).toBe(4);
        expect(editor.getMarkdown()).toMatch(markdown);
        expect(view.state.selection.empty).toBe(false);
        expect(view.state.selection.$anchor.parent.textContent).toBe("A");
        expect(view.state.selection.$head.parent.textContent).toBe("D");
        expect(blockTransformPreviewKey.getState(view.state)!.find()).toHaveLength(0);
        expect(undoDepth(view.state)).toBe(undoDepth(before) + 1);
        expect(undo(view.state, view.dispatch)).toBe(true);
        expect(view.state.doc.eq(before.doc)).toBe(true);
        expect(view.state.selection.eq(before.selection)).toBe(true);
      });
    },
  );

  it.each([
    [false, "heading-2"],
    [true, "heading-2"],
    [false, "ordered-list"],
    [true, "ordered-list"],
  ] as const)(
    "partial endpoint selection transforms whole blocks and preserves direction (reverse=%s, target=%s)",
    async (reverse, type) => {
      const editor = await createEditor("Before\n\nAlpha\n\nBeta\n\nGamma\n\nAfter");
      editor.editor.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        const blocks = textBlocks(view);
        const from = blocks[1]!.pos + 2;
        const to = blocks[3]!.pos + 3;
        view.dispatch(
          view.state.tr.setSelection(TextSelection.create(view.state.doc, reverse ? to : from, reverse ? from : to)),
        );
        expect(ctx.get(commandsCtx).call(transformCurrentBlockCommand.key, { type })).toBe(true);
        expect(view.state.doc.content.content.map((node) => node.type.name)).toEqual(
          type === "heading-2"
            ? ["paragraph", "heading", "heading", "heading", "paragraph"]
            : ["paragraph", "ordered_list", "paragraph"],
        );
        expect(textBlocks(view).map((block) => block.text)).toEqual(["Before", "Alpha", "Beta", "Gamma", "After"]);
        const selection = view.state.selection;
        expect(selection.anchor > selection.head).toBe(reverse);
        expect(selection.$from.parentOffset).toBe(2);
        expect(selection.$to.parentOffset).toBe(3);
      });
      expect(editor.getMarkdown()).toBe(
        type === "heading-2"
          ? "Before\n\n## Alpha\n\n## Beta\n\n## Gamma\n\nAfter\n"
          : "Before\n\n1. Alpha\n2. Beta\n3. Gamma\n\nAfter\n",
      );
      const restored = await createEditor(editor.getMarkdown());
      expect(restored.getMarkdown()).toBe(editor.getMarkdown());
    },
  );

  it.each(["blockquote", "callout"] as const)(
    "multiple paragraphs form one %s and round-trip with inline formatting",
    async (type) => {
      const editor = await createEditor("**A**\n\n[B](https://example.com)\n\n*C*");
      editor.editor.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        selectAllText(view);
        expect(ctx.get(commandsCtx).call(transformCurrentBlockCommand.key, { type })).toBe(true);
        expect(view.state.doc.childCount).toBe(1);
        expect(view.state.doc.firstChild!.type.name).toBe(type);
        expect(view.state.doc.firstChild!.childCount).toBe(3);
        expect(view.state.selection.empty).toBe(false);
      });
      const markdown = editor.getMarkdown();
      expect(markdown).toContain("**A**");
      expect(markdown).toContain("[B](https://example.com)");
      const restored = await createEditor(markdown);
      expect(restored.getMarkdown()).toBe(markdown);
    },
  );

  it("merges existing lists and paragraphs once and preserves checked states", async () => {
    const editor = await createEditor("Before\n\n- [x] A\n- [ ] B\n\nAfter");
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      selectAllText(view);
      expect(getBlockTransformTargets(ctx, view.state)).toHaveLength(3);
      expect(ctx.get(commandsCtx).call(transformCurrentBlockCommand.key, { type: "task-list" })).toBe(true);
      const items = view.state.doc.firstChild!.content.content;
      expect(items.map((item) => item.textContent)).toEqual(["Before", "A", "B", "After"]);
      expect(items.map((item) => item.attrs.checked)).toEqual([false, true, false, false]);
      expect(view.state.doc.childCount).toBe(1);
    });
  });

  it("retains selected nested list levels alongside adjacent paragraphs", async () => {
    const editor = await createEditor("- A\n  - B\n\nC");
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      selectAllText(view);
      expect(getBlockTransformTargets(ctx, view.state)).toHaveLength(3);
      expect(ctx.get(commandsCtx).call(transformCurrentBlockCommand.key, { type: "ordered-list" })).toBe(true);
      expect(view.state.doc.firstChild!.childCount).toBe(2);
      expect(textBlocks(view).map((block) => block.text)).toEqual(["A", "B", "C"]);
      expect(view.state.doc.firstChild!.firstChild!.lastChild!.type.name).toBe("ordered_list");
    });
  });

  it.each([
    ["A\n\n```\ncode\n```\n\nB", "ordered-list"],
    ["A\n\n---\n\nB", "callout"],
    ["A\n\n| H |\n| - |\n| X |\n\nB", "heading-2"],
    ["- A\n  - B\n\nC", "heading-2"],
    ["> A\n>\n> ```\n> code\n> ```\n\nB", "bullet-list"],
  ] as const)("unsupported mixed range is atomic: %s → %s", async (markdown, type) => {
    const editor = await createEditor(markdown);
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      selectAllText(view);
      const before = view.state;
      expect(canRunBlockTransform(ctx, before, type)).toBe(false);
      expect(ctx.get(commandsCtx).call(transformCurrentBlockCommand.key, { type, blockPosition: 0 })).toBe(false);
      expect(view.state).toBe(before);
    });
  });

  it.each([false, true])("one logical list keeps container semantics (caret=%s)", async (caret) => {
    const editor = await createEditor("- A\n- B\n\nAfter");
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      const blocks = textBlocks(view);
      view.dispatch(
        view.state.tr.setSelection(
          TextSelection.create(
            view.state.doc,
            caret ? blocks[1]!.pos : blocks[0]!.pos,
            blocks[1]!.pos + (caret ? 0 : 1),
          ),
        ),
      );
      expect(getBlockTransformTargets(ctx, view.state)).toHaveLength(1);
      expect(ctx.get(commandsCtx).call(transformCurrentBlockCommand.key, { type: "ordered-list" })).toBe(true);
      expect(view.state.doc.firstChild!.childCount).toBe(2);
      expect(view.state.doc.lastChild!.type.name).toBe("paragraph");
      expect(view.state.doc.lastChild!.textContent).toBe("After");
    });
  });

  it.each([false, true])("single paragraph keeps explicit hovered-block priority (caret=%s)", async (caret) => {
    const editor = await createEditor("A\n\nB");
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, caret ? 1 : 2)));
      expect(
        ctx.get(commandsCtx).call(transformCurrentBlockCommand.key, {
          type: "heading-2",
          blockPosition: view.state.doc.firstChild!.nodeSize,
        }),
      ).toBe(true);
      expect(view.state.doc.firstChild!.type.name).toBe("paragraph");
      expect(view.state.doc.lastChild!.type.name).toBe("heading");
    });
  });

  it("mixed existing headings are set to the requested type instead of toggled individually", async () => {
    const editor = await createEditor("## A\n\nB\n\n### C");
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      selectAllText(view);
      ctx.get(commandsCtx).call(transformCurrentBlockCommand.key, { type: "heading-2" });
      expect(view.state.doc.content.content.map((node) => [node.type.name, node.attrs.level])).toEqual([
        ["heading", 2],
        ["heading", 2],
        ["heading", 2],
      ]);
      ctx.get(commandsCtx).call(transformCurrentBlockCommand.key, { type: "paragraph" });
      expect(view.state.doc.content.content.every((node) => node.type.name === "paragraph")).toBe(true);
    });
  });

  it("previews the same logical list as transform without changing selection, Markdown or history", async () => {
    const editor = await createEditor("До\n\n- Первый\n- Второй\n\nПосле");
    const markdown = editor.getMarkdown();
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      const listPosition = view.state.doc.firstChild!.nodeSize;
      const list = view.state.doc.nodeAt(listPosition)!;
      const itemPosition = listPosition + 1 + list.firstChild!.nodeSize;
      view.dispatch(
        view.state.tr.setSelection(TextSelection.create(view.state.doc, itemPosition + 2, itemPosition + 4)),
      );
      const selection = view.state.selection;
      const historyDepth = undoDepth(view.state);
      const target = getBlockTransformContextAtPosition(ctx, view.state, itemPosition)!;
      expect(target.pos).toBe(listPosition);
      const range = { from: target.pos, to: target.pos + target.node.nodeSize };
      view.dispatch(view.state.tr.setMeta(blockTransformPreviewKey, [range]).setMeta("addToHistory", false));
      const decorations = blockTransformPreviewKey.getState(view.state)!.find();
      expect(decorations).toHaveLength(1);
      expect(decorations[0]).toMatchObject(range);
      expect(view.state.selection.eq(selection)).toBe(true);
      expect(editor.getMarkdown()).toBe(markdown);
      expect(undoDepth(view.state)).toBe(historyDepth);
      view.dispatch(view.state.tr.setMeta(blockTransformPreviewKey, null).setMeta("addToHistory", false));
      expect(blockTransformPreviewKey.getState(view.state)!.find()).toHaveLength(0);
      expect(view.state.selection.eq(selection)).toBe(true);
      expect(undoDepth(view.state)).toBe(historyDepth);
      view.dispatch(view.state.tr.setMeta(blockTransformPreviewKey, [range]));
      ctx.get(commandsCtx).call(transformCurrentBlockCommand.key, { type: "ordered-list", blockPosition: target.pos });
      expect(blockTransformPreviewKey.getState(view.state)!.find()).toHaveLength(0);
    });
    expect(editor.getMarkdown()).toMatch(/1\. Первый\n2\. Второй/);
  });

  it("ставит caret в явно выбранный пустой paragraph после преобразования в список", async () => {
    const editor = await createEditor("Первый paragraph\n\nВторой paragraph");

    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      const paragraph = paragraphSchema.type(ctx);
      const secondParagraphPosition = view.state.doc.firstChild!.nodeSize;
      view.dispatch(view.state.tr.insert(secondParagraphPosition, paragraph.create()));

      const trailingParagraphStart = secondParagraphPosition + 3;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, trailingParagraphStart)));

      expect(
        ctx.get(commandsCtx).call(transformCurrentBlockCommand.key, {
          type: "bullet-list",
          blockPosition: secondParagraphPosition,
        }),
      ).toBe(true);

      expect(view.state.doc.content.content.map((node) => node.type.name)).toEqual([
        "paragraph",
        "bullet_list",
        "paragraph",
      ]);
      expect(view.state.selection.$from.node(-2).type.name).toBe("bullet_list");

      view.dispatch(view.state.tr.insertText("Пункт между абзацами"));
    });

    expect(editor.getMarkdown()).toMatch(/^Первый paragraph\n\n[-*+] Пункт между абзацами\n\nВторой paragraph\n?$/);
  });
});

describe("nested list transform targets", () => {
  const markdown =
    "1. Parent A\n   1. Child A **bold** [link](https://example.com)\n      - [x] Grandchild A\n      - [ ] Grandchild B\n   2. Child B\n   3. Child C\n2. Parent B\n\nOutside";
  const childText = "Child A bold link";

  it("uses the same logical owner for movement and the grip inside a callout", async () => {
    const editor = await createEditor("> [!note]\n> Intro\n>\n> > Quote\n>\n> 1. Parent\n>    1. Child");
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      for (const text of ["Intro", "Quote", "Parent", "Child"]) {
        selectEditorText(view, text);
        const position = view.state.selection.from;
        const handle = getBlockHandlePosition(view.state.doc, position)!;
        expect(view.state.doc.nodeAt(handle)!.type.name).toBe(
          ["Parent", "Child"].includes(text) ? "list_item" : "callout",
        );
        expect(getBlockTarget(view.state)?.from).toBe(handle);
      }
    });
  });

  it("resolves root, nested and third-level anchors with separate transforms and movement targets", async () => {
    const editor = await createEditor(markdown);
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      for (const [text, depth] of [
        ["Parent A", 1],
        ["Child B", 3],
        ["Grandchild B", 5],
        [childText, 3],
        ["Parent B", 1],
      ] as const) {
        selectEditorText(view, text, 1);
        const anchor = getBlockHandlePosition(view.state.doc, view.state.selection.from)!;
        const target = getBlockTransformContextAtPosition(ctx, view.state, anchor)!;
        expect(view.state.doc.resolve(target.pos + 1).depth).toBe(depth);
        expect(target.node.type.name).toMatch(/^(bullet|ordered)_list$/);
        expect(prepareBlockMenuTarget(ctx, view, anchor)).toBe(target.pos);
        expect(getBlockTarget(view.state)?.from).toBe(anchor);
        expect(view.state.doc.nodeAt(anchor)!.type.name).toBe("list_item");
      }
    });
  });

  it.each(
    ["Child A bold link", "Child B", "Child C", "Grandchild A", "Grandchild B"].flatMap((text) =>
      (["bullet-list", "ordered-list", "task-list"] as const)
        .filter((type) => type !== (text.startsWith("Grandchild") ? "task-list" : "ordered-list"))
        .map((type) => ({ text, type })),
    ),
  )("$text → $type changes only its complete level", async ({ text, type }) => {
    const editor = await createEditor(markdown);
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      selectEditorText(view, text, 2, 2);
      const before = view.state;
      const target = getBlockTransformContextAtPosition(
        ctx,
        before,
        getBlockHandlePosition(before.doc, before.selection.from)!,
      )!;
      expect(ctx.get(commandsCtx).call(transformCurrentBlockCommand.key, { type, blockPosition: target.pos })).toBe(
        true,
      );
      const converted = view.state.doc.nodeAt(target.pos)!;
      expect(converted.childCount).toBe(text.startsWith("Grandchild") ? 2 : 3);
      expect(converted.type.name).toBe(type === "ordered-list" ? "ordered_list" : "bullet_list");
      converted.forEach((item, _offset, index) => {
        expect(item.attrs.checked).toBe(type === "task-list" ? false : null);
        expect(item.content.eq(target.node.child(index).content)).toBe(true);
      });
      expect(view.state.doc.firstChild!.type.name).toBe("ordered_list");
      expect(view.state.doc.firstChild!.lastChild!.eq(before.doc.firstChild!.lastChild!)).toBe(true);
      if (text.startsWith("Grandchild")) {
        expect(view.state.doc.resolve(target.pos).parent.type.name).toBe("list_item");
        expect(view.state.doc.resolve(target.pos).node(3).type.name).toBe("ordered_list");
      }
      expect(view.state.selection.eq(before.selection)).toBe(true);
      expect(view.hasFocus()).toBe(true);
      view.state.doc.check();
      const after = view.state;
      expect(undoDepth(after)).toBe(undoDepth(before) + 1);
      expect(undo(view.state, view.dispatch)).toBe(true);
      expect(view.state.doc.eq(before.doc)).toBe(true);
      expect(view.state.selection.eq(before.selection)).toBe(true);
      expect(redo(view.state, view.dispatch)).toBe(true);
      expect(view.state.doc.eq(after.doc)).toBe(true);
    });
    const serialized = editor.getMarkdown();
    expect(serialized).toContain("**bold** [link](https://example.com)");
    const restored = await createEditor(serialized);
    expect(restored.getMarkdown()).toBe(serialized);
  });

  it("converts a nested task list to ordered without changing the bullet parent", async () => {
    const editor = await createEditor("* Parent\n  * [x] A\n  * [ ] B\n* Other");
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      selectEditorText(view, "B");
      ctx.get(commandsCtx).call(transformCurrentBlockCommand.key, { type: "ordered-list" });
    });
    expect(editor.getMarkdown()).toBe("* Parent\n  1. A\n  2. B\n* Other\n");
  });

  it("uses the whole level's type for mixed items and keeps existing checks", async () => {
    const editor = await createEditor("1. Parent\n   * [x] Done\n   * Plain\n   * [ ] Open");
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      selectEditorText(view, "Done", 1);
      const anchor = getBlockHandlePosition(view.state.doc, view.state.selection.from)!;
      const target = getBlockTransformContextAtPosition(ctx, view.state, anchor)!;
      expect(target.type).toBe("bullet-list");
      expect(getBlockTransformContextAtPosition(ctx, view.state, target.pos)!.type).toBe(target.type);
      ctx.get(commandsCtx).call(transformCurrentBlockCommand.key, { type: "task-list" });
      const list = view.state.doc.nodeAt(target.pos)!;
      expect(list.content.content.map((item) => item.attrs.checked)).toEqual([true, false, false]);
      expect(view.state.selection.$head.parent.textContent).toBe("Done");
    });
    expect(editor.getMarkdown()).toMatch(/1\. Parent\n\s+\* \[x\] Done\n\s+\* \[ \] Plain\n\s+\* \[ \] Open/);
    const restored = await createEditor(editor.getMarkdown());
    expect(restored.getMarkdown()).toBe(editor.getMarkdown());
  });

  it.each([
    ["Child B", "Child C", ["ordered_list", "ordered_list", "bullet_list", "bullet_list"], [null, null, true, false]],
    [childText, "Child C", ["ordered_list", "bullet_list", "bullet_list"], [null, false, true]],
    ["Parent A", "Parent B", ["bullet_list", "bullet_list", "bullet_list"], [false, false, true]],
    ["Parent A", "Outside", ["bullet_list", "bullet_list", "bullet_list"], [false, false, true]],
  ] as const)("selection %s through %s overrides an unrelated hovered anchor", async (start, end, names, checked) => {
    const editor = await createEditor(markdown);
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      const texts = textBlocks(view);
      const from = texts.find((block) => block.text === start)!.pos + 1;
      const to = texts.find((block) => block.text === end)!.pos + end.length;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, to, from)));
      const before = view.state;
      const outside = texts.at(-1)!.pos - 1;
      expect(
        ctx.get(commandsCtx).call(transformCurrentBlockCommand.key, { type: "task-list", blockPosition: outside }),
      ).toBe(true);
      const lists: { name: string; checked: unknown }[] = [];
      view.state.doc.descendants((node) => {
        if (/^(bullet|ordered)_list$/.test(node.type.name))
          lists.push({ name: node.type.name, checked: node.firstChild!.attrs.checked });
      });
      expect(lists.map((list) => list.name)).toEqual(names);
      expect(lists.map((list) => list.checked)).toEqual(checked);
      expect(view.state.selection.anchor).toBeGreaterThan(view.state.selection.head);
      expect(view.state.selection.$from.parentOffset).toBe(1);
      expect(textBlocks(view).map((block) => block.text)).toEqual(texts.map((block) => block.text));
      view.state.doc.check();
      const after = view.state;
      expect(undo(view.state, view.dispatch)).toBe(true);
      expect(view.state.doc.eq(before.doc)).toBe(true);
      expect(redo(view.state, view.dispatch)).toBe(true);
      expect(view.state.doc.eq(after.doc)).toBe(true);
    });
    const restored = await createEditor(editor.getMarkdown());
    expect(restored.getMarkdown()).toBe(editor.getMarkdown());
  });
});
