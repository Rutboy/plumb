import { setLanguage } from "@/i18n";
import { editorViewCtx } from "@milkdown/kit/core";
import { undo, redo } from "@milkdown/kit/prose/history";
import { NodeSelection } from "@milkdown/kit/prose/state";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { act } from "react";
import { confirmImageUploadNavigation } from "../../image-upload-navigation";
import { KakDelaEditorBuilder } from "../../core";
import {
  configureReliableImageBlockSchema,
  createMarkdownPersistenceController,
  createReliableMarkdownListener,
} from "@/lib/editor/milkdown-reliability";
import { imageBlock } from "./index";
import { beginImageOperation } from "./operations";
import { imagePresetWidth, imageSizeSelection, IMAGE_SIZE_PRESETS } from "./controls";
import { fireEvent, waitFor, within } from "@testing-library/dom";

const editors: KakDelaEditorBuilder[] = [];
beforeEach(() => setLanguage("ru"));
const originalScrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
beforeAll(() => Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value() {} }));
afterAll(() => {
  if (originalScrollIntoView) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", originalScrollIntoView);
  else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
});

it.each([false, true])("ED-14 resets only display width from the existing size menu (mobile=%s)", async (mobile) => {
  const upload = vi.fn(async () => "/unexpected.png");
  const { root, view, position, editor } = await create(upload, mobile);
  fireEvent.input(root.querySelector(".caption-input")!, { target: { value: "Edited caption" } });
  const before = editor.getMarkdown();
  view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, position)));
  if (mobile) {
    await act(async () => fireEvent.click(root.querySelector(".image-wrapper img")!));
  }
  fireEvent.keyDown(document.querySelector('[aria-label^="Размер изображения:"]')!, { key: "ArrowDown" });
  const option = await waitFor(() => within(document.body).getByRole("option", { name: "Исходный размер" }));
  fireEvent.keyDown(option, { key: "Enter" });
  await waitFor(() => expect(view.state.doc.nodeAt(position)!.attrs.displayWidth).toBeNull());
  expect(editor.getMarkdown()).toContain('![Edited caption](/old.png "Edited caption")');
  expect(upload).not.toHaveBeenCalled();
  undo(view.state, view.dispatch);
  expect(editor.getMarkdown()).toBe(before);
  redo(view.state, view.dispatch);
  expect(view.state.doc.nodeAt(position)!.attrs.displayWidth).toBeNull();
});
afterEach(async () => {
  setLanguage("en");
  await Promise.all(editors.splice(0).map((editor) => editor.destroy()));
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

async function create(upload: (_file: File) => Promise<string> = vi.fn(async () => "/new.png"), mobile = false) {
  const root = document.body.appendChild(document.createElement("div"));
  const editor = new KakDelaEditorBuilder({
    root,
    defaultValue: 'До\n\n![alt|320](/old.png "Подпись")\n\n![duplicate](/old.png)\n\nПосле',
  });
  editor.addFeature(imageBlock, { onUpload: upload, mobile });
  editor.editor.config(configureReliableImageBlockSchema);
  editors.push(editor);
  await editor.create();
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  return { editor, root, view, position: view.state.doc.firstChild!.nodeSize };
}

it("maps asynchronous work past text edits and preserves the latest alt/caption/width, with Undo/Redo", async () => {
  const { view, editor, position } = await create();
  const operation = beginImageOperation(view, position)!;
  view.dispatch(view.state.tr.insertText("новый ", 1));
  const mapped = operation.position()!;
  expect(mapped).toBeGreaterThan(position);
  view.dispatch(
    view.state.tr
      .setNodeAttribute(mapped, "caption", "Новая подпись")
      .setNodeAttribute(mapped, "alt", "Новый alt")
      .setNodeAttribute(mapped, "displayWidth", 160),
  );
  expect(operation.commit("/new.png")).toBe(true);
  expect(editor.getMarkdown()).toContain('![Новый alt|160](/new.png "Новая подпись")');
  expect(editor.getMarkdown()).toContain("![duplicate](/old.png)");
  expect(undo(view.state, view.dispatch)).toBe(true);
  expect(editor.getMarkdown()).toContain('![Новый alt|160](/old.png "Новая подпись")');
  expect(redo(view.state, view.dispatch)).toBe(true);
  expect(editor.getMarkdown()).toContain("/new.png");
});

it.each(["readonly-resume", "cancel-navigation"])("ED-06 fences empty-picker upload after %s", async (action) => {
  let finish!: (src: string) => void;
  const { editor, root, view, position } = await create(
    () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
  );
  view.dispatch(view.state.tr.setNodeAttribute(position, "src", ""));
  const before = editor.getMarkdown();
  const fileInput = root.querySelector('.milkdown-image-block input[type="file"]')!;
  fireEvent.change(fileInput, { target: { files: [new File(["data"], "image.png", { type: "image/png" })] } });
  if (action === "readonly-resume") {
    editor.setReadonly(true);
    editor.setReadonly(false);
  } else {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    expect(confirmImageUploadNavigation()).toBe(true);
  }
  await act(async () => {
    finish("/late-image.png");
  });
  expect(editor.getMarkdown()).toBe(before);
  expect(editor.getMarkdown()).not.toContain("late-image");
});

it.each(["delete", "replace", "readonly", "readonly-resume", "cancel"])(
  "rejects stale work after %s without changing an identical-source neighbour",
  async (action) => {
    const { view, editor, position } = await create();
    const operation = beginImageOperation(view, position)!;
    if (action === "delete") view.dispatch(view.state.tr.delete(position, position + 1));
    if (action === "replace") view.dispatch(view.state.tr.setNodeAttribute(position, "src", "/other.png"));
    if (action === "readonly") editor.setReadonly(true);
    if (action === "readonly-resume") {
      editor.setReadonly(true);
      editor.setReadonly(false);
    }
    if (action === "cancel") operation.cancel();
    const before = editor.getMarkdown();
    expect(operation.commit("/wrong.png")).toBe(false);
    expect(editor.getMarkdown()).toBe(before);
    expect(editor.getMarkdown()).toContain("![duplicate](/old.png)");
  },
);

it("keeps the same NodeView during a successful replacement and preserves the original on failure", async () => {
  let finish!: (src: string) => void;
  const upload = vi.fn<(_file: File) => Promise<string>>(
    () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
  );
  const { root, view, position, editor } = await create(upload);
  view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, position)));
  const block = root.querySelector(".milkdown-image-block")!;
  const input = block.querySelector('input[type="file"]')!;
  fireEvent.click(document.querySelector(".image-actions button:has(svg.lucide-refresh-cw)")!);
  fireEvent.change(input, { target: { files: [new File(["data"], "photo.png", { type: "image/png" })] } });
  finish("");
  await waitFor(() => expect(block.querySelector('[role="alert"]')).not.toBeNull());
  expect(editor.getMarkdown()).toContain('![alt|320](/old.png "Подпись")');
  fireEvent.click(document.querySelector(".image-actions button:has(svg.lucide-refresh-cw)")!);
  fireEvent.change(input, { target: { files: [new File(["new data"], "photo.png", { type: "image/png" })] } });
  finish("/new.png");
  await waitFor(() => expect(editor.getMarkdown()).toContain('![alt|320](/new.png "Подпись")'));
  expect(root.querySelector(".milkdown-image-block")).toBe(block);
});

it("commits caption input immediately and hides mutation controls when permissions change", async () => {
  const { root, view, position, editor } = await create();
  fireEvent.input(root.querySelector(".caption-input")!, { target: { value: "Без задержки" } });
  expect(editor.getMarkdown()).toContain("Без задержки");
  view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, position)));
  expect(document.querySelector(".image-actions")).not.toBeNull();
  editor.setReadonly(true);
  expect(document.querySelector(".image-actions")).toBeNull();
  expect(root.querySelector(".image-resize-handle")).toBeNull();
});

it("uses the same non-modal toolbar on mobile, dismissing outside without changing Markdown", async () => {
  const { root, editor } = await create(undefined, true);
  const before = editor.getMarkdown();
  const image = root.querySelector(".image-wrapper img")!;
  await act(async () => fireEvent.click(image));
  expect(document.querySelector(".image-actions")).not.toBeNull();
  expect(document.querySelector('[data-slot="sheet-content"]')).toBeNull();
  expect(root.querySelector(".image-mobile-actions")).toBeNull();
  fireEvent.pointerDown(document.body);
  await waitFor(() => expect(document.querySelector(".image-actions")).toBeNull());
  await act(async () => fireEvent.click(image));
  expect(document.querySelector(".image-actions")).not.toBeNull();
  editor.setReadonly(true);
  expect(document.querySelector(".image-actions")).toBeNull();
  expect(editor.getMarkdown()).toBe(before);
});

it("does not reuse the deleted NodeView's upload for an identical-source neighbour", async () => {
  let finish!: (src: string) => void;
  const upload = vi.fn<(_file: File) => Promise<string>>(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const { root, view, position, editor } = await create(upload);
  view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, position)));
  const block = root.querySelector(".milkdown-image-block")!;
  fireEvent.click(document.querySelector(".image-actions button:has(svg.lucide-refresh-cw)")!);
  fireEvent.change(block.querySelector('input[type="file"]')!, {
    target: { files: [new File(["data"], "photo.png", { type: "image/png" })] },
  });
  view.dispatch(view.state.tr.delete(position, position + 1));
  finish("/late.png");
  await waitFor(() => expect(root.querySelectorAll(".milkdown-image-block")).toHaveLength(1));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(editor.getMarkdown()).toContain("![duplicate](/old.png)");
  expect(editor.getMarkdown()).not.toContain("late.png");
});

it("makes every preset distinct in both narrow and wide columns", () => {
  for (const column of [288, 360, 720]) {
    const widths = IMAGE_SIZE_PRESETS.map(({ fraction }) => imagePresetWidth(column, fraction));
    expect(new Set(widths).size).toBe(4);
    expect(widths).toEqual([column / 4, column / 2, (column * 3) / 4, column]);
  }
});

it("edits one caption/alt field atomically without a dirty barrier, preserving legacy metadata until input", async () => {
  const markdown = '![old|320](/photo.png "Caption")';
  const controller = createMarkdownPersistenceController(markdown);
  const onChange = vi.fn();
  const root = document.body.appendChild(document.createElement("div"));
  const editor = new KakDelaEditorBuilder({ root, defaultValue: markdown });
  editor.addFeature(imageBlock);
  editor.editor
    .config(configureReliableImageBlockSchema)
    .use(createReliableMarkdownListener(controller, () => ({ onChange, onDirty: vi.fn() })));
  editors.push(editor);
  await editor.create();
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  fireEvent.click(root.querySelector(".image-wrapper img")!);
  expect(editor.getMarkdown().trim()).toBe(markdown);
  const input = root.querySelector(".caption-input")!;
  expect(input).toHaveValue("old");
  expect(document.querySelector(".image-alt-field")).toBeNull();
  fireEvent.input(input, { target: { value: "New description" } });
  expect(view.state.doc.firstChild!.attrs.alt).toBe("New description");
  expect(view.state.doc.firstChild!.attrs.caption).toBe("New description");
  expect(controller.pendingNestedControl).toBeNull();
  await waitFor(() =>
    expect(onChange).toHaveBeenCalledWith(
      expect.stringContaining('![New description|320](/photo.png "New description")'),
    ),
  );
  expect(controller.dirtySinceEmit).toBe(false);
  expect(undo(view.state, view.dispatch)).toBe(true);
  expect(editor.getMarkdown().trim()).toBe(markdown);
});

it("recognizes the current preset and labels imported or dragged widths explicitly", () => {
  expect(imageSizeSelection(180, 720).label).toBe(IMAGE_SIZE_PRESETS[0].label);
  expect(imageSizeSelection(320, 720).value).toBe("custom");
  expect(imageSizeSelection(320, 720).label).toContain("320 px");
  expect(imageSizeSelection(null, 720).value).toBe("original");
});
