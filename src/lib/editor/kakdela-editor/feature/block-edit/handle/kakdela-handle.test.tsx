import { setLanguage } from "@/i18n";
import { commandsCtx, editorViewCtx } from "@milkdown/kit/core";
import { NodeSelection, TextSelection, type PluginView } from "@milkdown/kit/prose/state";
import { fireEvent, waitFor } from "@testing-library/dom";
import { computePosition } from "@floating-ui/dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { KakDelaEditorBuilder } from "../../../core";
import { KakDelaEditor } from "../../../editor";
import { transformCurrentBlockCommand } from "../../../commands/block";
import { getBlockHandlePosition } from "../../../commands/block-position";
import { blockTransformPreview, blockTransformPreviewKey } from "../transform-preview";
import { createEditorBlockHandleView } from "./kakdela-handle";
import { listItem } from "../../list-item";
import { registerLinkEdit } from "../../../utils/selection-toolbar";

vi.mock("@floating-ui/dom", () => ({
  autoUpdate: (_anchor: unknown, _content: unknown, update: () => void) => {
    update();
    return () => {};
  },
  computePosition: vi.fn(async (anchor: { getBoundingClientRect(): DOMRect }) => ({
    x: 0,
    y: anchor.getBoundingClientRect().top,
  })),
  flip: vi.fn(),
  offset: vi.fn(),
  shift: vi.fn(),
}));

let editor: KakDelaEditorBuilder;
let handleView: PluginView;
let root: HTMLElement;

function startDrag(handle: HTMLElement) {
  const grip = handle.querySelector<HTMLButtonElement>(".editor-block-drag-handle")!;
  fireEvent.mouseDown(grip, { button: 0 });
  const data = {
    types: [] as string[],
    setData(type: string) {
      this.types.push(type);
    },
    getData: () => "",
    setDragImage: vi.fn(),
  };
  fireEvent.dragStart(grip, { dataTransfer: data });
  return {
    at(target: HTMLElement, type: "dragover" | "drop", y: number) {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 210, clientY: y });
      Object.defineProperty(event, "dataTransfer", { value: data });
      target.dispatchEvent(event);
    },
    end: () => fireEvent.dragEnd(grip),
  };
}

async function setupDrag() {
  root = document.body.appendChild(document.createElement("div"));
  editor = new KakDelaEditorBuilder({ root, defaultValue: "First\n\nSecond\n\nThird" });
  await editor.create();
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  const rect = new DOMRect(150, 0, 600, 400);
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([rect] as unknown as DOMRectList);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(rect);
  vi.spyOn(view, "coordsAtPos").mockReturnValue({ left: 200, right: 200, top: 20, bottom: 40 });
  const last = view.state.doc.content.size - view.state.doc.lastChild!.nodeSize;
  const hit = vi.spyOn(view, "posAtCoords").mockReturnValue({ pos: last + 1, inside: last, affinity: 0 });
  handleView = editor.editor.action((ctx) => createEditorBlockHandleView(ctx, view));
  view.focus();
  const handle = root.querySelector<HTMLElement>(".editor-block-handle")!;
  await waitFor(() => expect(handle.querySelector(".editor-block-drag-handle")).toBeTruthy());
  return { view, hit, drag: startDrag(handle) };
}

it.each(["blur", "pointercancel", "touchcancel", "lostpointercapture", "escape", "outside"])(
  "removes the drag UI and ignores further movement after %s",
  async (reason) => {
    const { view, drag } = await setupDrag();
    const before = view.state.doc;
    drag.at(view.dom, "dragover", 390);
    expect(root.querySelector(".kakdela-block-drag-line")).toBeInTheDocument();
    if (reason === "blur") window.dispatchEvent(new Event("blur"));
    else if (reason === "escape") fireEvent.keyDown(view.dom, { key: "Escape" });
    else if (reason === "outside") drag.at(root, "drop", 390);
    else view.dom.dispatchEvent(new Event(reason, { bubbles: true }));
    drag.at(view.dom, "dragover", 392);
    expect(root.querySelector(".kakdela-block-drag-line")).toBeNull();
    expect(root.querySelector(".kakdela-block-drag-preview")).toBeNull();
    expect(view.dom.dataset.dragging).toBe("false");
    drag.at(view.dom, "drop", 392);
    expect(view.state.doc).toBe(before);
  },
);

it("cleans up if resolving the final drop throws, without mutating the document", async () => {
  const { view, hit, drag } = await setupDrag();
  const before = view.state.doc;
  const failure = new Error("Cannot resolve drop");
  function onError(event: ErrorEvent) {
    if (event.error === failure) event.preventDefault();
  }
  window.addEventListener("error", onError);
  try {
    drag.at(view.dom, "dragover", 390);
    expect(root.querySelector(".kakdela-block-drag-line")).toBeInTheDocument();
    hit.mockImplementationOnce(() => {
      throw failure;
    });
    drag.at(view.dom, "drop", 300);
    expect(root.querySelector(".kakdela-block-drag-line")).toBeNull();
    expect(view.dom.dataset.dragging).toBe("false");
    expect(view.state.doc).toBe(before);
  } finally {
    window.removeEventListener("error", onError);
  }
});

it("clears the preview on a drop back at the source without changing the document", async () => {
  const { view, hit, drag } = await setupDrag();
  const before = view.state.doc;
  drag.at(view.dom, "dragover", 390);
  expect(root.querySelector(".kakdela-block-drag-line")).toBeInTheDocument();
  hit.mockReturnValue({ inside: 0, pos: 1, affinity: 0 });
  drag.at(view.dom, "drop", 15);
  expect(root.querySelector(".kakdela-block-drag-line")).toBeNull();
  expect(view.state.doc).toBe(before);
});

it("can close the public editor while the external drop indicator is waiting to hide", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const mounted = new KakDelaEditor({ root: host, initialValue: "First\n\nSecond" });
  await mounted.create();
  vi.useFakeTimers();
  try {
    const view = mounted.editor.action((ctx) => ctx.get(editorViewCtx));
    view.dom.dispatchEvent(new Event("dragleave", { bubbles: true }));
    await mounted.destroy();
    expect(() => vi.advanceTimersByTime(35)).not.toThrow();
    expect(host.querySelector(".milkdown-drop-indicator")).toBeNull();
  } finally {
    vi.useRealTimers();
    host.remove();
  }
});

it("reuses a single drag preview across target changes without altering sibling geometry", async () => {
  const { view, hit, drag } = await setupDrag();
  drag.at(view.dom, "dragover", 390);
  const line = root.querySelector(".kakdela-block-drag-line");
  const preview = root.querySelector(".kakdela-block-drag-preview");
  expect(line).toBeInTheDocument();
  const middle = view.state.doc.firstChild!.nodeSize;
  hit.mockReturnValue({ inside: middle, pos: middle + 1, affinity: 0 });
  drag.at(view.dom, "dragover", 380);
  expect(root.querySelector(".kakdela-block-drag-line")).toBe(line);
  expect(root.querySelector(".kakdela-block-drag-preview")).toBe(preview);
  expect(Array.from(root.querySelectorAll("style")).some((style) => style.textContent?.includes("margin-bottom"))).toBe(
    false,
  );
  drag.end();
});
it.each([false, true])("retains the hovered block through its own link input with selection=%s", async (selected) => {
  root = document.createElement("div");
  document.body.append(root);
  editor = new KakDelaEditorBuilder({ root, defaultValue: "Alpha\n\nBeta" });
  await editor.create();
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, selected ? 4 : 1)));
  vi.mocked(computePosition).mockImplementation(
    async (anchor) => ({ x: 0, y: anchor.getBoundingClientRect().top }) as Awaited<ReturnType<typeof computePosition>>,
  );
  const original = view.state.doc;
  const rect = new DOMRect(150, 0, 600, 200);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(rect);
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([rect] as unknown as DOMRectList);
  vi.spyOn(view, "posAtCoords").mockReturnValue({ pos: 8, inside: 7, affinity: 0 });
  vi.spyOn(view, "coordsAtPos").mockReturnValue({ left: 180, right: 180, top: 60, bottom: 80 });
  handleView = editor.editor.action((ctx) => createEditorBlockHandleView(ctx, view));
  const move = (target: Element) => {
    const event = new MouseEvent("pointermove", { bubbles: true, clientX: 210, clientY: 70 });
    Object.defineProperty(event, "pointerType", { value: "mouse" });
    target.dispatchEvent(event);
  };
  move(view.dom);
  const handle = root.querySelector<HTMLElement>(".editor-block-handle")!;
  await waitFor(() => expect(handle.dataset.show).toBe("true"));
  const popup = document.createElement("div");
  const input = document.createElement("input");
  popup.append(input);
  document.body.append(popup);
  let popupRect = rect;
  Object.defineProperty(popup, "getBoundingClientRect", { value: () => popupRect });
  const unregister = registerLinkEdit(view, popup);
  try {
    expect(handle.dataset.show).toBe("false");
    move(input);
    input.focus();
    fireEvent.change(input, { target: { value: "https://example.com" } });
    popupRect = new DOMRect(900, 300, 200, 80);
    popup.setAttribute("data-position", "clear");
    await waitFor(() => expect(handle.dataset.show).toBe("true"));
    expect(handle.style.top).toBe("60px");
    expect(view.state.doc).toBe(original);
    const foreign = document.createElement("button");
    document.body.append(foreign);
    try {
      move(foreign);
      expect(handle.dataset.show).toBe("false");
    } finally {
      foreign.remove();
    }
  } finally {
    unregister();
    popup.remove();
  }
});
beforeEach(() => {
  setLanguage("ru");
  vi.stubGlobal("DragEvent", MouseEvent);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(async () => {
  setLanguage("en");
  handleView?.destroy?.();
  await editor?.destroy();
  root?.remove();
  vi.restoreAllMocks();
  vi.mocked(computePosition).mockReset();
  vi.unstubAllGlobals();
});

it("restores a stationary hover after access preparation and hides it when access is lost", async () => {
  root = document.createElement("div");
  document.body.append(root);
  editor = new KakDelaEditorBuilder({ root, defaultValue: "Alpha\n\nBeta" });
  await editor.create();
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  view.setProps({ editable: () => false });
  const original = view.state.doc;
  const rect = new DOMRect(150, 0, 600, 200);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(rect);
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([rect] as unknown as DOMRectList);
  vi.spyOn(view, "posAtCoords").mockReturnValue({
    pos: original.firstChild!.nodeSize + 1,
    inside: original.firstChild!.nodeSize,
    affinity: 0,
  });
  vi.spyOn(view, "coordsAtPos").mockReturnValue({ left: 180, right: 180, top: 60, bottom: 80 });
  handleView = editor.editor.action((ctx) => createEditorBlockHandleView(ctx, view));
  const hover = new MouseEvent("pointermove", { bubbles: true, clientX: 210, clientY: 70 });
  Object.defineProperty(hover, "pointerType", { value: "mouse" });
  root.querySelectorAll("p")[1]!.dispatchEvent(hover);
  const handle = root.querySelector<HTMLElement>(".editor-block-handle")!;
  expect(handle.dataset.show).toBe("false");
  view.setProps({ editable: () => true });
  handleView.update?.(view, view.state);
  await waitFor(() => {
    expect(handle.dataset.show).toBe("true");
    expect(handle.style.top).toBe("60px");
  });
  view.setProps({ editable: () => false });
  handleView.update?.(view, view.state);
  expect(handle.dataset.show).toBe("false");
  expect(view.state.doc).toBe(original);
});

it("retargets ordinary and nested task checkbox chrome even when coordinates point to a previous item", async () => {
  root = document.createElement("div");
  document.body.append(root);
  editor = new KakDelaEditorBuilder({
    root,
    defaultValue: "- [ ] Parent\n  - [ ] Child\n    continuation\n- [ ] Other",
  });
  editor.addFeature(listItem);
  await editor.create();
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  const lines: { pos: number; y: number }[] = [];
  view.state.doc.descendants((node, pos) => {
    if (node.isTextblock) lines.push({ pos: pos + 1, y: 20 + lines.length * 40 });
  });
  const rect = new DOMRect(150, 0, 600, 400);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(rect);
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([rect] as unknown as DOMRectList);
  vi.spyOn(view, "posAtCoords").mockReturnValue({ pos: lines[0]!.pos, inside: 0, affinity: 0 });
  vi.spyOn(view, "coordsAtPos").mockImplementation((pos) => {
    const line = [...lines].reverse().find((line) => line.pos <= pos)!;
    return { left: 180, right: 180, top: line.y, bottom: line.y + 20 };
  });
  handleView = editor.editor.action((ctx) => createEditorBlockHandleView(ctx, view));
  const labels = root.querySelectorAll(".label-wrapper");
  for (const index of [1, 2, 0]) {
    const hover = new MouseEvent("pointermove", { bubbles: true, clientX: 180, clientY: lines[index]!.y + 10 });
    Object.defineProperty(hover, "pointerType", { value: "mouse" });
    labels[index]!.dispatchEvent(hover);
    await waitFor(() =>
      expect(root.querySelector<HTMLElement>(".editor-block-handle")!.style.top).toBe(`${lines[index]!.y}px`),
    );
  }
});

it("clears a hovered target outside the editor before late positioning can cover another block", async () => {
  root = document.createElement("div");
  document.body.append(root);
  editor = new KakDelaEditorBuilder({ root, defaultValue: "Alpha\n\nBeta" });
  await editor.create();
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  const documentBefore = view.state.doc;
  const rect = new DOMRect(150, 0, 600, 200);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(rect);
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([rect] as unknown as DOMRectList);
  vi.spyOn(view, "posAtCoords").mockReturnValue({
    pos: documentBefore.firstChild!.nodeSize + 1,
    inside: documentBefore.firstChild!.nodeSize,
    affinity: 0,
  });
  vi.spyOn(view, "coordsAtPos").mockReturnValue({ left: 180, right: 180, top: 60, bottom: 80 });
  handleView = editor.editor.action((ctx) => createEditorBlockHandleView(ctx, view));
  const hover = new MouseEvent("pointermove", { bubbles: true, clientX: 210, clientY: 70 });
  Object.defineProperty(hover, "pointerType", { value: "mouse" });
  view.dom.dispatchEvent(hover);
  const handle = root.querySelector<HTMLElement>(".editor-block-handle")!;
  await waitFor(() => expect(handle.dataset.show).toBe("true"));

  let finishPosition!: (value: Awaited<ReturnType<typeof computePosition>>) => void;
  const position = new Promise<Awaited<ReturnType<typeof computePosition>>>((resolve) => {
    finishPosition = resolve;
  });
  vi.mocked(computePosition).mockReturnValueOnce(position);
  handleView.update?.(view, view.state);
  const navigation = document.createElement("button");
  document.body.append(navigation);
  try {
    const leave = new MouseEvent("pointermove", { bubbles: true, clientX: 0, clientY: 0 });
    Object.defineProperty(leave, "pointerType", { value: "mouse" });
    navigation.dispatchEvent(leave);
    const hiddenImmediately = handle.dataset.show === "false";
    finishPosition({ x: 0, y: 60, placement: "left", strategy: "absolute", middlewareData: {} });
    await position;
    expect(hiddenImmediately).toBe(true);
    expect(handle.dataset.show).toBe("false");
    expect(handle.dataset.positioned).toBe("false");
    expect(view.state.doc).toBe(documentBefore);
  } finally {
    navigation.remove();
  }
});

it("stacks controls when scroll-container clamping would cover the task checkbox", async () => {
  root = document.createElement("div");
  document.body.append(root);
  editor = new KakDelaEditorBuilder({ root, defaultValue: "- [x] Completed" });
  editor.addFeature(listItem);
  await editor.create();
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  const documentBefore = view.state.doc;
  const rect = new DOMRect(150, 20, 600, 80);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains("editor-block-handle")) {
      return this.dataset.compact === "true" ? new DOMRect(96, 20, 42, 114) : new DOMRect(96, 20, 114, 42);
    }
    return rect;
  });
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([rect] as unknown as DOMRectList);
  vi.spyOn(view, "coordsAtPos").mockReturnValue({ left: 180, right: 180, top: 30, bottom: 50 });
  vi.spyOn(view, "posAtCoords").mockReturnValue({ pos: 3, inside: 2, affinity: 0 });
  vi.mocked(computePosition).mockResolvedValue({
    x: 96,
    y: 20,
    placement: "left",
    strategy: "absolute",
    middlewareData: { compactGutter: { overlaps: true } },
  });
  handleView = editor.editor.action((ctx) => createEditorBlockHandleView(ctx, view));
  const hover = new MouseEvent("pointermove", { bubbles: true, clientX: 160, clientY: 40 });
  Object.defineProperty(hover, "pointerType", { value: "mouse" });
  root.querySelector(".label-wrapper")!.dispatchEvent(hover);
  const handle = root.querySelector<HTMLElement>(".editor-block-handle")!;
  await waitFor(() => expect(handle.dataset.compact).toBe("true"));
  await waitFor(() => expect(handle.dataset.positioned).toBe("true"));
  expect(handle.getBoundingClientRect().right).toBeLessThan(rect.left);
  expect(handle.querySelectorAll("button")).toHaveLength(3);
  expect(view.state.doc).toBe(documentBefore);
});

it("keeps a compact nested handle outside the editor content instead of covering an ancestor checkbox", async () => {
  root = document.createElement("div");
  document.body.append(root);
  editor = new KakDelaEditorBuilder({ root, defaultValue: "- [ ] Parent\n  - [ ] Child" });
  editor.addFeature(listItem);
  await editor.create();
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  const documentBefore = view.state.doc;
  const editorRect = new DOMRect(150, 0, 600, 400);
  const child = root.querySelectorAll(".milkdown-list-item-block")[1]!;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this === child) return new DOMRect(182, 60, 568, 100);
    if (this.classList.contains("editor-block-handle"))
      return new DOMRect(
        parseFloat(this.style.left) || 0,
        parseFloat(this.style.top) || 0,
        this.dataset.compact === "true" ? 32 : 114,
        this.dataset.compact === "true" ? 104 : 42,
      );
    return editorRect;
  });
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([editorRect] as unknown as DOMRectList);
  vi.spyOn(view, "coordsAtPos").mockReturnValue({ left: 214, right: 214, top: 60, bottom: 80 });
  vi.spyOn(view, "posAtCoords").mockReturnValue({ pos: view.posAtDOM(child, 0), inside: -1, affinity: 0 });
  vi.mocked(computePosition).mockImplementation(async (reference, floating) => {
    const rect = reference.getBoundingClientRect();
    const compact = (floating as HTMLElement).dataset.compact === "true";
    const width = compact ? 32 : 114,
      height = compact ? 104 : 42;
    return {
      x: rect.left - width - 4,
      y: rect.top + rect.height / 2 - height / 2,
      placement: "left",
      strategy: "absolute",
      middlewareData: { compactGutter: { overlaps: !compact } },
    };
  });
  handleView = editor.editor.action((ctx) => createEditorBlockHandleView(ctx, view));
  const hover = new MouseEvent("pointermove", { bubbles: true, clientX: 190, clientY: 70 });
  Object.defineProperty(hover, "pointerType", { value: "mouse" });
  child.querySelector(".label-wrapper")!.dispatchEvent(hover);
  const handle = root.querySelector<HTMLElement>(".editor-block-handle")!;
  await waitFor(() => expect(handle.dataset.positioned).toBe("true"));
  expect(handle.dataset.compact).toBe("true");
  expect(handle.getBoundingClientRect().right).toBeLessThanOrEqual(editorRect.left);
  expect(handle.getBoundingClientRect().top + handle.getBoundingClientRect().height / 2).toBe(70);
  expect(view.state.doc).toBe(documentBefore);
});

it("refreshes a keyboard target even when PM selection did not change, and drags that block", async () => {
  root = document.createElement("div");
  document.body.append(root);
  editor = new KakDelaEditorBuilder({ root, defaultValue: "Alpha\n\nBeta" });
  await editor.create();
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  view.setProps({ handleScrollToSelection: () => true });
  const second = view.state.doc.firstChild!.nodeSize;
  const rect = new DOMRect(150, 0, 600, 400);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(rect);
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([rect] as unknown as DOMRectList);
  vi.spyOn(view, "coordsAtPos").mockImplementation((pos) => ({
    left: 200,
    right: 200,
    top: pos < second ? 20 : 60,
    bottom: pos < second ? 40 : 80,
  }));
  vi.spyOn(view, "posAtCoords").mockReturnValue({ pos: second + 1, inside: second, affinity: 0 });
  handleView = editor.editor.action((ctx) => createEditorBlockHandleView(ctx, view));
  view.focus();
  const before = view.state.selection;
  const hover = new MouseEvent("pointermove", { bubbles: true, clientX: 210, clientY: 70 });
  Object.defineProperty(hover, "pointerType", { value: "mouse" });
  view.dom.dispatchEvent(hover);
  const handle = root.querySelector<HTMLElement>(".editor-block-handle")!;
  await waitFor(() => expect(handle.style.top).toBe("60px"));
  // Home at the already-started caret does not require a PM transaction.
  // It still releases the hover target and must move controls back to Alpha.
  fireEvent.keyDown(view.dom, { key: "Home" });
  fireEvent.keyUp(view.dom, { key: "Home" });
  expect(view.state.selection.eq(before)).toBe(true);
  await waitFor(() => expect(handle.style.top).toBe("20px"));
  fireEvent.mouseDown(handle.querySelector('[aria-label="Действия блока"]')!, { button: 0 });
  expect(view.state.selection.eq(before)).toBe(true);
  const drag = startDrag(handle);
  expect(view.hasFocus()).toBe(true);
  expect(view.state.selection.eq(before)).toBe(true);
  drag.at(view.dom, "dragover", 390);
  expect(root.querySelector(".kakdela-block-drag-preview")).toHaveTextContent("Alpha");
  drag.at(view.dom, "drop", 390);
  expect(view.state.doc.firstChild?.textContent).toBe("Beta");
  expect(view.state.doc.lastChild?.textContent).toBe("Alpha");
});

it("discards a drag payload if the document changes before drop", async () => {
  root = document.body.appendChild(document.createElement("div"));
  editor = new KakDelaEditorBuilder({ root, defaultValue: "First\n\nSecond" });
  await editor.create();
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  const rect = new DOMRect(150, 0, 600, 400);
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([rect] as unknown as DOMRectList);
  vi.spyOn(view, "coordsAtPos").mockReturnValue({ left: 200, right: 200, top: 20, bottom: 40 });
  handleView = editor.editor.action((ctx) => createEditorBlockHandleView(ctx, view));
  view.focus();
  const handle = root.querySelector<HTMLElement>(".editor-block-handle")!;
  await waitFor(() => expect(handle.dataset.show).toBe("true"));
  const grip = handle.querySelector(".editor-block-drag-handle")!;
  fireEvent.mouseDown(grip, { button: 0 });
  fireEvent.dragStart(grip, { dataTransfer: { clearData: vi.fn(), setData: vi.fn(), setDragImage: vi.fn() } });
  expect(view.dom.dataset.dragging).toBe("true");
  const prior = view.state;
  view.dispatch(view.state.tr.insertText("Revised ", 1));
  handleView.update?.(view, prior);
  const updated = view.state.doc;
  expect(view.dom.dataset.dragging).toBe("false");
  const otherEditor = root.appendChild(document.createElement("div"));
  const drop = new Event("drop", { bubbles: true, cancelable: true });
  otherEditor.dispatchEvent(drop);
  expect(view.state.doc).toBe(updated);
});

it("keeps the nested logical target across ancestor gutters and handle buttons, then retargets each level", async () => {
  root = document.createElement("div");
  document.body.append(root);
  editor = new KakDelaEditorBuilder({
    root,
    defaultValue:
      "1. Parent\n   1. Child A\n      1. Grandchild A\n      2. Grandchild B\n   2. Child B\n2. Other\n\n---\n\nAfter",
  });
  editor.editor.use([transformCurrentBlockCommand, blockTransformPreview]);
  await editor.create();
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  view.setProps({ handleScrollToSelection: () => true });
  const rows: { pos: number; y: number; text: string }[] = [];
  view.state.doc.descendants((node, pos) => {
    if (node.isTextblock) rows.push({ pos: pos + 1, y: 20 + rows.length * 30, text: node.textContent });
  });
  const rect = new DOMRect(150, 0, 600, 400);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(rect);
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([rect] as unknown as DOMRectList);
  vi.spyOn(view, "coordsAtPos").mockImplementation((pos) => {
    const row = rows.find((row) => row.pos === pos)!;
    return { left: 200, right: 200, top: row.y, bottom: row.y + 20 };
  });
  let hit = rows[0]!.pos;
  vi.spyOn(view, "posAtCoords").mockImplementation(() => ({ pos: hit, inside: hit - 1, affinity: 0 }));
  handleView = editor.editor.action((ctx) => createEditorBlockHandleView(ctx, view));
  const handle = root.querySelector<HTMLElement>(".editor-block-handle")!;
  const hover = (row: (typeof rows)[number], target: Element = view.dom) => {
    const event = new MouseEvent("pointermove", { bubbles: true, clientX: 210, clientY: row.y + 10 });
    Object.defineProperty(event, "pointerType", { value: "mouse" });
    target.dispatchEvent(event);
  };

  for (const index of [0, 1, 2, 3, 4, 0]) {
    const row = rows[index]!;
    hit = row.pos;
    hover(row);
    await waitFor(() => expect(handle.dataset.show).toBe("true"));
    // Pointer hits the root container while moving left along the same row.
    hit = rows[0]!.pos;
    hover(row);
    const button = handle.querySelector<HTMLButtonElement>('[aria-label="Преобразовать блок"]')!;
    hover(row, button);
    fireEvent.pointerDown(button, { button: 0, pointerType: "mouse" });
    // jsdom PointerEvent does not carry button in all versions; keyboard is
    // another real preparation/open path sharing the captured hovered target.
    fireEvent.keyDown(button, { key: "Enter" });
    await waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull());
    const anchor = getBlockHandlePosition(view.state.doc, row.pos)!;
    const listPosition = view.state.doc.resolve(anchor).before();
    expect(
      blockTransformPreviewKey
        .getState(view.state)!
        .find()
        .map(({ from }) => from),
    ).toEqual([listPosition]);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
  }

  editor.editor.action((ctx) =>
    ctx.get(commandsCtx).call(transformCurrentBlockCommand.key, {
      type: "task-list",
      blockPosition: getBlockHandlePosition(view.state.doc, rows[2]!.pos)!,
    }),
  );
  // Desktop indication must follow the same selected targets as TopBar, even
  // when the handle itself is hovering an unrelated ordered parent.
  for (const [start, end, activeLabel] of [
    [0, 4, null],
    [2, 3, "Список задач"],
  ] as const) {
    const previous = view.state;
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, rows[start]!.pos, rows[end]!.pos + rows[end]!.text.length),
      ),
    );
    handleView.update?.(view, previous);
    hit = rows[0]!.pos;
    hover(rows[0]!);
    await waitFor(() => expect(handle.querySelector('[aria-label="Преобразовать блок"]')).not.toBeNull());
    fireEvent.keyDown(handle.querySelector('[aria-label="Преобразовать блок"]')!, { key: "Enter" });
    await waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull());
    const checked = document.querySelectorAll('[role="menuitemradio"][aria-checked="true"]');
    expect(checked).toHaveLength(activeLabel ? 1 : 0);
    if (activeLabel) expect(checked[0]).toHaveTextContent(activeLabel);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
  }

  // Drag keeps item identity, even after a nested transform target was shown.
  const child = rows[4]!;
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, child.pos)));
  hit = child.pos;
  hover(child);
  await waitFor(() => expect(handle.dataset.show).toBe("true"));
  const childDrag = startDrag(handle);
  hit = rows[1]!.pos;
  childDrag.at(view.dom, "dragover", 10);
  expect(root.querySelector(".kakdela-block-drag-preview")).toHaveTextContent("Child B");
  expect(view.state.selection.from).toBe(child.pos);
  childDrag.end();

  // A non-editable atom owns its pointer events. Hovering it must replace the
  // previous text target instead of leaving the handle on that neighbour.
  hit = view.state.doc.firstChild!.nodeSize;
  const atomPosition = hit;
  const atom = view.nodeDOM(hit) as HTMLElement;
  atom.contentEditable = "false";
  hover({ pos: hit, y: 220, text: "" }, atom);
  await waitFor(() => expect(handle.querySelector('[aria-label="Преобразовать блок"]')).toBeNull());
  // Native controls can report the neighbouring text position at the atom's
  // centre. Its DOM owner still determines the hovered block.
  const nativeControl = document.createElement("button");
  atom.append(nativeControl);
  hit = hit + 2;
  hover({ pos: hit, y: 220, text: "" }, nativeControl);
  await waitFor(() => expect(handle.dataset.show).toBe("true"));
  const atomDrag = startDrag(handle);
  atomDrag.at(view.dom, "dragover", 390);
  expect(root.querySelector(".kakdela-block-drag-preview")).toHaveTextContent("Разделитель");
  expect(view.state.doc.nodeAt(atomPosition)!.type.name).toBe("hr");
  atomDrag.end();

  // An explicitly selected nested list cannot drop at the document level.
  const listPosition = view.state.doc.resolve(getBlockHandlePosition(view.state.doc, child.pos)!).before();
  const previous = view.state;
  view.focus();
  view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, listPosition)));
  handleView.update?.(view, previous);
  await waitFor(() => expect(handle.querySelector('[aria-label="Преобразовать блок"]')).not.toBeNull());
  const listDrag = startDrag(handle);
  hit = atomPosition + 1;
  listDrag.at(view.dom, "dragover", 390);
  expect(root.querySelector(".kakdela-block-drag-preview")).toBeNull();
  listDrag.end();
  expect(view.state.selection.from).toBe(listPosition);
  expect(view.state.doc.nodeAt(listPosition)!.type.name).toBe("ordered_list");

  // The explicitly selected document-level list can move past the divider.
  const beforeRootSelection = view.state;
  view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, 0)));
  handleView.update?.(view, beforeRootSelection);
  const rootDrag = startDrag(handle);
  rootDrag.at(view.dom, "dragover", 390);
  expect(root.querySelector(".kakdela-block-drag-preview")).toHaveTextContent("Нумерованный список");
  rootDrag.end();
});
