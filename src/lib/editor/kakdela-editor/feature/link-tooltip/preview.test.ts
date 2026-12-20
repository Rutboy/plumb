import { editorViewCtx } from "@milkdown/kit/core";
import { TextSelection } from "@milkdown/kit/prose/state";
import { afterEach, expect, it, vi } from "vitest";
import { KakDelaEditorBuilder } from "../../core";
import { linkTooltip } from "./index";
import { linkTooltipAPI } from "./state";

let editor: KakDelaEditorBuilder | undefined;
let root: HTMLElement | undefined;

afterEach(async () => {
  await editor?.destroy();
  root?.remove();
  vi.restoreAllMocks();
});

async function fixture() {
  root = document.createElement("div");
  document.body.append(root);
  editor = new KakDelaEditorBuilder({ root, defaultValue: "[Link](https://example.com)\n\nSelected text" });
  linkTooltip(editor.editor);
  await editor.create();
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  vi.spyOn(view, "posAtCoords").mockReturnValue({ pos: 2, inside: 0, affinity: 0 });
  vi.spyOn(view, "coordsAtPos").mockReturnValue({ left: 0, right: 20, top: 0, bottom: 20 });
  const select = (from: number, to = from) => {
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)));
    view.focus();
  };
  const hover = () => view.dom.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
  const preview = root.querySelector<HTMLElement>(".milkdown-link-preview")!;
  return { view, select, hover, preview };
}

it("cancels queued hover when selection starts and restores hover after collapse", async () => {
  const { select, hover, preview } = await fixture();
  select(8);
  hover();
  select(7, 15);
  await new Promise((resolve) => setTimeout(resolve, 80));
  expect(preview.dataset.show).toBe("false");
  hover();
  await new Promise((resolve) => setTimeout(resolve, 80));
  expect(preview.dataset.show).toBe("false");
  select(8);
  hover();
  await vi.waitFor(() => expect(preview.dataset.show).toBe("true"));
});

it("hides an already hovered preview on selection, but allows explicit link insertion", async () => {
  const { select, hover, preview } = await fixture();
  select(8);
  hover();
  await vi.waitFor(() => expect(preview.dataset.show).toBe("true"));
  preview.dispatchEvent(new MouseEvent("mouseenter"));
  select(7, 15);
  expect(preview.dataset.show).toBe("false");
  editor!.editor.action((ctx) => ctx.get(linkTooltipAPI.key).addLink(7, 15));
  expect(root!.querySelector<HTMLElement>(".milkdown-link-edit")!.dataset.show).toBe("true");
  expect(preview.dataset.show).toBe("false");
});

it("cancels pending hover on teardown", async () => {
  const { select, hover, view } = await fixture();
  select(8);
  hover();
  await editor!.destroy();
  editor = undefined;
  await new Promise((resolve) => setTimeout(resolve, 80));
  expect(view.posAtCoords).not.toHaveBeenCalled();
});

it("rechecks a stationary hover when asynchronous text selection collapses", async () => {
  const { select, hover, preview } = await fixture();
  select(7, 15);
  hover();
  select(8);
  // Native selectionchange can follow mousemove after closing link edit.
  await vi.waitFor(() => expect(preview.dataset.show).toBe("true"));
});

it("returns focus before the next key when confirming an existing link", async () => {
  const { view, select } = await fixture();
  select(2);
  editor!.editor.action((ctx) =>
    ctx.get(linkTooltipAPI.key).editLink(view.state.doc.firstChild!.firstChild!.marks[0]!, 1, 5),
  );
  const input = root!.querySelector<HTMLInputElement>(".milkdown-link-edit input")!;
  await vi.waitFor(() => expect(input).toBe(document.activeElement));
  input.value = "https://example.com/changed";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  expect(view.hasFocus()).toBe(true);
  expect(view.state.doc.firstChild!.firstChild!.marks[0]!.attrs.href).toBe("https://example.com/changed");
});
