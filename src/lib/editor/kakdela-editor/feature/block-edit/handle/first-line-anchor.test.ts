import type { ActiveNode } from "@milkdown/kit/plugin/block";
import type { EditorView } from "@milkdown/kit/prose/view";
import { expect, it, vi } from "vitest";

import { firstLineAnchorRect } from "./first-line-anchor";

function atomFixture(contentRect: DOMRect) {
  const block = document.createElement("div");
  const content = document.createElement("div");
  vi.spyOn(block, "getBoundingClientRect").mockReturnValue(new DOMRect(120, 180, 560, contentRect.height + 40));
  vi.spyOn(content, "getBoundingClientRect").mockReturnValue(contentRect);

  const active = {
    el: block,
    $pos: { pos: 7 },
    node: { isTextblock: false, isAtom: true, firstChild: null },
  } as unknown as ActiveNode;
  const view = {
    nodeDOM: vi.fn(() => content),
  } as unknown as EditorView;

  return { active, view };
}

it("top-aligns the handle with the content band of a tall atom block", () => {
  const handleHeight = 40;
  const { active, view } = atomFixture(new DOMRect(120, 200, 560, 180));

  const anchor = firstLineAnchorRect(active, view, handleHeight);
  const floatingTop = anchor.top + anchor.height / 2 - handleHeight / 2;

  expect(anchor).toMatchObject({ left: 120, top: 200, width: 560, height: 40 });
  expect(floatingTop).toBe(200);
});

it("keeps a short atom centred on its rendered height", () => {
  const handleHeight = 40;
  const { active, view } = atomFixture(new DOMRect(120, 200, 560, 2));

  const anchor = firstLineAnchorRect(active, view, handleHeight);

  expect(anchor.height).toBe(2);
  expect(anchor.top + anchor.height / 2 - handleHeight / 2).toBe(181);
});

it("keeps text blocks anchored to their measured first line", () => {
  const block = document.createElement("p");
  vi.spyOn(block, "getBoundingClientRect").mockReturnValue(new DOMRect(120, 180, 560, 72));
  const active = {
    el: block,
    $pos: { pos: 7 },
    node: { isTextblock: true, isAtom: false, firstChild: null },
  } as unknown as ActiveNode;
  const view = {
    coordsAtPos: vi.fn(() => ({ left: 132, right: 132, top: 204, bottom: 226 })),
  } as unknown as EditorView;

  const anchor = firstLineAnchorRect(active, view, 40);

  expect(anchor).toMatchObject({ left: 120, top: 204, width: 560, height: 22 });
  expect(view.coordsAtPos).toHaveBeenCalledWith(8, 1);
});
