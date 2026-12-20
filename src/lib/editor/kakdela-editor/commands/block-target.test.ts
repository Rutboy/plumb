import { editorViewCtx } from "@milkdown/kit/core";
import { NodeSelection, TextSelection } from "@milkdown/kit/prose/state";
import { CellSelection } from "@milkdown/kit/prose/tables";
import { afterEach, expect, it } from "vitest";

import { KakDelaEditor, type KakDelaEditorConfig } from "../editor";
import { extendBlockTarget, getBlockTarget, getBlockTargetRanges, getWholeListTarget } from "./block-target";

let editor: KakDelaEditor;

async function setup(markdown: string, features: Pick<KakDelaEditorConfig, "images"> = {}) {
  const root = document.body.appendChild(document.createElement("div"));
  editor = new KakDelaEditor({ root, initialValue: markdown, ...features });
  await editor.create();
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  const text = (value: string) => {
    let position = -1;
    view.state.doc.descendants((node, pos) => {
      if (node.isTextblock && node.textContent === value) position = pos + 1;
    });
    expect(position).toBeGreaterThan(0);
    return position;
  };
  const select = (anchor: number, head = anchor) => {
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, anchor, head)));
    return view.state;
  };
  return { view, text, select, doc: view.state.doc };
}

afterEach(async () => {
  await editor.destroy();
  document.body.replaceChildren();
});

it("keeps a partial text selection and resolves the explicitly invoked handle separately", async () => {
  const { text, select } = await setup("# Title\n\nAlpha\n\nBeta");
  const alpha = text("Alpha");
  const state = select(alpha + 3, alpha + 1);
  expect(getBlockTarget(state)?.from).toBe(alpha - 1);
  expect(getBlockTarget(state, { handle: text("Title") - 1 })?.from).toBe(0);
  expect(state.selection.anchor).toBe(alpha + 3);
  expect(state.selection.head).toBe(alpha + 1);
});

it("uses the same sibling interval for either direction, including intervening atoms", async () => {
  const { text, select } = await setup("# Title\n\n---\n\nAlpha\n\nOutside");
  const a = text("Title") + 2;
  const b = text("Alpha") + 1;
  for (const [anchor, head] of [
    [a, b],
    [b, a],
  ]) {
    const state = select(anchor, head);
    const target = getBlockTarget(state, { handle: 0 })!;
    expect(getBlockTargetRanges(target).map(({ from }) => state.doc.nodeAt(from)?.type.name)).toEqual([
      "heading",
      "hr",
      "paragraph",
    ]);
    expect(getBlockTarget(state, { handle: text("Outside") - 1 })?.from).toBe(text("Outside") - 1);
  }
});

it("selects the nearest item, its own list, and only compatible siblings for explicit ranges", async () => {
  const { doc, text, select } = await setup("- Parent\n  - [ ] Child A\n  - [x] Child B\n- Other\n\nAfter");
  const state = select(text("Child A"));
  const item = getBlockTarget(state)!;
  expect(doc.nodeAt(item.from)?.type.name).toBe("list_item");
  const list = getWholeListTarget(item)!;
  expect(doc.nodeAt(list.from)?.childCount).toBe(2);
  expect(doc.nodeAt(list.from)?.firstChild?.textContent).toBe("Child A");
  const sibling = getBlockTarget(select(text("Child B")))!;
  expect(extendBlockTarget(item, sibling)?.to).toBe(sibling.to);
  expect(extendBlockTarget(item, getBlockTarget(select(text("Other")))!)).toBeNull();
  expect(getBlockTarget(select(text("After"), text("Child B")))?.from).toBe(0);
});

it("uses the same complete quote when a text range crosses its nested list in either direction", async () => {
  const { text, select } = await setup("Outside\n\n> Intro\n>\n> - One\n> - Two\n\nAfter");
  for (const [anchor, head] of [
    [text("Intro") + 1, text("One") + 1],
    [text("One") + 1, text("Intro") + 1],
  ]) {
    const target = getBlockTarget(select(anchor, head))!;
    expect(target.$from.nodeAfter?.type.name).toBe("blockquote");
    expect(target.$from.nodeAfter?.textContent).toBe("IntroOneTwo");
  }
});

it("keeps table internals out of caret targets and allows explicit table and atom selection", async () => {
  const { doc, text, view, select } = await setup("Outside\n\n| A | B |\n| - | - |\n| C | D |\n\n---");
  const state = select(text("C") + 1);
  expect(getBlockTarget(state)).toBeNull();
  const table = getBlockTarget(state, { wholeTable: true })!;
  expect(doc.nodeAt(table.from)?.type.name).toBe("table");
  const cells: number[] = [];
  view.state.doc.descendants((node, pos) => {
    if (node.type.spec.tableRole === "cell") cells.push(pos);
  });
  view.dispatch(view.state.tr.setSelection(CellSelection.create(view.state.doc, cells[0]!, cells[1]!)));
  expect(getBlockTarget(view.state)).toBeNull();
  expect(getBlockTarget(view.state, { wholeTable: true })?.from).toBe(table.from);
  const atom = table.to;
  view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, atom)));
  expect(doc.nodeAt(getBlockTarget(view.state)!.from)?.type.name).toBe("hr");
});

it("resolves quote and callout wrappers and includes an image atom between text ends", async () => {
  const { text, select } = await setup(
    '> Quoted\n\n> [!note]\n> Callout\n\n![Image](/favicon.ico "Caption")\n\nAfter',
    { images: { enabled: true, upload: async () => null } },
  );
  const quoted = select(text("Quoted"));
  expect(getBlockTarget(quoted)?.$from.nodeAfter?.type.name).toBe("blockquote");
  const callout = select(text("Callout") + 2, text("Callout"));
  expect(getBlockTarget(callout)?.$from.nodeAfter?.type.name).toBe("callout");
  const range = getBlockTarget(select(text("Callout") + 2, text("After") + 3))!;
  expect(getBlockTargetRanges(range).map(({ from }) => range.$from.doc.nodeAt(from)?.type.name)).toEqual([
    "callout",
    "image-block",
    "paragraph",
  ]);
});
