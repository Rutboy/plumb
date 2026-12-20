import { setLanguage } from "@/i18n";
import { editorViewCtx, remarkStringifyOptionsCtx, serializerCtx } from "@milkdown/kit/core";
import { DOMParser as ProseMirrorDOMParser, Slice } from "@milkdown/kit/prose/model";
import { AllSelection, NodeSelection, TextSelection } from "@milkdown/kit/prose/state";
import { closeHistory, redo, undo, undoDepth } from "@milkdown/kit/prose/history";
import { DecorationSet } from "@milkdown/kit/prose/view";
import { uploadConfig } from "@milkdown/kit/plugin/upload";
import { fireEvent, screen, waitFor } from "@testing-library/dom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Toaster, toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { normalizePastedHtml } from "@/components/clipboard-normalization";
import { KakDelaEditor, type KakDelaEditorConfig } from "@/lib/editor/kakdela-editor";
import { confirmImageUploadNavigation } from "../../image-upload-navigation";
import { getBlockTarget } from "../../commands/block-target";
import { moveBlock } from "../../commands/move-block";
import { externalMarkdownPatchMeta } from "@/lib/editor/transaction-meta";
import { getGroups } from "../block-edit/menu/config";
import {
  configureReliableImageBlockSchema,
  configureReliableImageClipboardSchema,
  createMarkdownPersistenceController,
  createReliableMarkdownListener,
} from "@/lib/editor/milkdown-reliability";

const editors: KakDelaEditor[] = [];
const roots: HTMLElement[] = [];
const toasters: Root[] = [];
beforeEach(() => {
  setLanguage("ru");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

async function mountToaster() {
  const host = document.body.appendChild(document.createElement("div"));
  roots.push(host);
  const toaster = createRoot(host);
  toasters.push(toaster);
  await act(async () => toaster.render(createElement(Toaster)));
}

afterEach(async () => {
  await Promise.all(editors.splice(0).map((editor) => editor.destroy()));
  await act(async () => toasters.splice(0).forEach((toaster) => toaster.unmount()));
  roots.splice(0).forEach((root) => root.remove());
  setLanguage("en");
  toast.dismiss();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function fileList(files: readonly File[]): FileList {
  const list = [...files] as File[] & { item(index: number): File | null };
  list.item = (index) => list[index] ?? null;
  return list as unknown as FileList;
}

function clipboardData(files: readonly File[] = [], data: { html?: string; text?: string } = {}): DataTransfer {
  const items = files.map((file) => ({
    kind: "file",
    type: file.type,
    getAsFile: () => file,
  }));
  return {
    files: fileList(files),
    items: { ...items, length: items.length },
    getData(type: string) {
      if (type === "text/html") return data.html ?? "";
      if (type === "text/plain") return data.text ?? "";
      return "";
    },
  } as unknown as DataTransfer;
}

function paste(editor: KakDelaEditor, transfer: DataTransfer) {
  return editor.editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const event = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, "clipboardData", { value: transfer });

    const html = transfer.getData("text/html");
    let slice = Slice.empty;
    if (html) {
      const transformed = view.someProp("transformPastedHTML", (handler) => handler(html, view)) ?? html;
      const template = document.createElement("template");
      template.innerHTML = transformed;
      const parser = view.someProp("clipboardParser") ?? ProseMirrorDOMParser.fromSchema(view.state.schema);
      slice = parser.parseSlice(template.content, {
        context: view.state.selection.$from,
        preserveWhitespace: true,
      });
      template.remove();
    }

    return view.someProp("handlePaste", (handler) => handler(view, event, slice)) ?? false;
  });
}

function setCaret(editor: KakDelaEditor, text: string, offset: number) {
  editor.editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    let position = -1;
    view.state.doc.descendants((node, nodePosition) => {
      if (position >= 0 || !node.isText || !node.text) return;
      const textOffset = node.text.indexOf(text);
      if (textOffset >= 0) position = nodePosition + textOffset + offset;
    });
    if (position < 0) throw new Error(`Text not found: ${text}`);
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, position)));
  });
}

function insertAtCaret(editor: KakDelaEditor, text: string) {
  editor.editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    view.dispatch(view.state.tr.insertText(text));
  });
}

function markdown(editor: KakDelaEditor) {
  return editor.editor.action((ctx) => ctx.get(serializerCtx)(ctx.get(editorViewCtx).state.doc));
}

async function createEditor(
  initialValue: string,
  upload: (file: File) => Promise<string | null>,
  onUploadStart = vi.fn(),
  canCreate = () => true,
  extensions: KakDelaEditorConfig["extensions"] = [],
) {
  const root = document.createElement("div");
  document.body.append(root);
  roots.push(root);

  const editor = new KakDelaEditor({
    root,
    initialValue,
    images: { enabled: true, upload, onUploadStart, canCreate },
    extensions,
    transformPastedHTML: normalizePastedHtml,
    configure(ctx) {
      configureReliableImageClipboardSchema(ctx);
      configureReliableImageBlockSchema(ctx);
      ctx.update(remarkStringifyOptionsCtx, (previous) => ({
        ...previous,
        resourceLink: true,
      }));
    },
  });
  editors.push(editor);
  await editor.create();
  return { editor, onUploadStart };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
}

describe("clipboard image paste", () => {
  it("queues every image selected in the block picker and replaces only its original empty block", async () => {
    const first = deferred<string>(),
      second = deferred<string>();
    const upload = vi.fn((file: File) => (file.name === "first.png" ? first.promise : second.promise));
    const { editor } = await createEditor("Before picker", upload);
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.insert(view.state.doc.content.size, view.state.schema.nodes["image-block"].create()));
    });
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    fireEvent.change(input, {
      target: {
        files: [
          new File(["a"], "first.png", { type: "image/png" }),
          new File(["b"], "second.png", { type: "image/png" }),
        ],
      },
    });
    expect(upload).toHaveBeenCalledTimes(2);
    expect(input.multiple).toBe(true);
    second.resolve("/api/images/second");
    first.resolve("/api/images/first");
    await waitFor(() => expect(markdown(editor)).toContain("/api/images/second"));
    expect(markdown(editor)).toContain("Before picker");
    expect(markdown(editor).indexOf("/api/images/first")).toBeLessThan(markdown(editor).indexOf("/api/images/second"));
    expect(document.querySelectorAll(".milkdown-image-block")).toHaveLength(2);
  });
  it("offers the whole batch immediately and preserves order when completions arrive in reverse", async () => {
    const first = deferred<string>(),
      second = deferred<string>();
    const upload = vi.fn((file: File) => (file.name === "first.png" ? first.promise : second.promise));
    const { editor } = await createEditor("Anchor", upload);
    setCaret(editor, "Anchor", 6);
    paste(
      editor,
      clipboardData([
        new File(["a"], "first.png", { type: "image/png" }),
        new File(["b"], "second.png", { type: "image/png" }),
      ]),
    );
    expect(upload).toHaveBeenCalledTimes(2);
    second.resolve("/api/images/second");
    first.resolve("/api/images/first");
    await waitFor(() => expect(markdown(editor)).toContain("/api/images/second"));
    expect(markdown(editor).indexOf("/api/images/first")).toBeLessThan(markdown(editor).indexOf("/api/images/second"));
  });
  it.each([
    "<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>",
    '<p>Before</p><img src="https://example.com/figure.png" alt="Diagram"><p>After</p>',
  ])("ED-28 prefers meaningful HTML over its PNG preview: %s", async (html) => {
    const upload = vi.fn(async () => "/unnecessary.png");
    const { editor } = await createEditor("Anchor", upload);
    setCaret(editor, "Anchor", 6);
    const transfer = clipboardData([new File(["png"], "preview.png", { type: "image/png" })], {
      html,
      text: "A\tB\n1\t2",
    });
    expect(paste(editor, transfer)).toBe(true);
    expect(upload).not.toHaveBeenCalled();
    if (html.startsWith("<table")) expect(markdown(editor)).toMatch(/\|.*A.*\|.*B.*\|/);
    else {
      expect(markdown(editor)).toContain("Before");
      expect(markdown(editor)).toContain("Diagram");
      expect(markdown(editor)).toContain("After");
    }
  });
  it.each(["drop at document start", "selected first image"])(
    "ED-01 cancels a %s target when the whole document is replaced",
    async (target) => {
      vi.stubGlobal("DragEvent", MouseEvent);
      const pending = deferred<string>();
      const { editor } = await createEditor("![Before](/api/images/original)\n\nTrailing", () => pending.promise);
      const files = clipboardData([new File(["png"], "image.png", { type: "image/png" })]);
      editor.editor.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        if (target === "drop at document start") {
          vi.spyOn(view, "posAtCoords").mockReturnValue({ pos: 0, inside: -1, affinity: 0 });
          const event = new MouseEvent("drop", { bubbles: true, cancelable: true }) as DragEvent;
          Object.defineProperty(event, "dataTransfer", { value: files });
          expect(view.someProp("handleDrop", (handler) => handler(view, event, Slice.empty, false))).toBe(true);
        } else view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, 0)));
      });
      if (target === "selected first image") paste(editor, files);
      editor.editor.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        view.dispatch(
          view.state.tr.replaceWith(
            0,
            view.state.doc.content.size,
            view.state.schema.nodes.paragraph.create(null, view.state.schema.text("New document")),
          ),
        );
      });
      pending.resolve("/api/images/obsolete");
      await waitFor(() => expect(document.querySelector(".image-upload-placeholder")).toBeNull());
      expect(markdown(editor).trim()).toBe("New document");
    },
  );

  it("keeps a pending image replacement when a proposed block move touches its bookmark", async () => {
    const pending = deferred<string>();
    const { editor } = await createEditor(
      "First\n\nSecond\n\n![Before](/api/images/original)\n\nNext\n\nLast",
      () => pending.promise,
    );
    const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
    const doc = view.state.doc;
    const image = doc.child(0).nodeSize + doc.child(1).nodeSize;
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(doc, image)));
    expect(paste(editor, clipboardData([new File(["png"], "image.png", { type: "image/png" })]))).toBe(true);
    const before = view.state;
    const first = getBlockTarget(before, { handle: 0 })!;
    const last = getBlockTarget(before, { handle: doc.content.size - doc.lastChild!.nodeSize })!;
    expect(moveBlock(before, first, "down", view.dispatch, view)).toBe(false);
    expect(moveBlock(before, last, "up", view.dispatch, view)).toBe(false);
    expect(view.state.doc).toBe(before.doc);
    expect(undoDepth(view.state)).toBe(undoDepth(before));
    pending.resolve("/api/images/replacement");
    await waitFor(() => expect(markdown(editor)).toContain("/api/images/replacement"));
    expect(markdown(editor)).toMatch(/^First\s+Second\s+!\[/);
    expect(markdown(editor)).not.toContain("/api/images/original");
  });

  it.each(["readonly", "external replacement"])(
    "ED-04 reports %s interruption once without creating authored or persistence changes",
    async (reason) => {
      await mountToaster();
      const pending = deferred<string>();
      const onChange = vi.fn();
      const onDirty = vi.fn();
      const { editor } = await createEditor(
        "Original",
        () => pending.promise,
        vi.fn(),
        () => true,
        [
          createReliableMarkdownListener(createMarkdownPersistenceController("Original"), () => ({
            onChange,
            onDirty,
          })),
        ],
      );
      paste(editor, clipboardData([new File(["png"], "image.png", { type: "image/png" })]));
      onChange.mockClear();
      onDirty.mockClear();
      act(() => {
        if (reason === "readonly") {
          editor.setReadonly(true);
          editor.setReadonly(true);
        } else
          editor.editor.action((ctx) => {
            const view = ctx.get(editorViewCtx);
            view.dispatch(view.state.tr.insertText("Cloud ", 1).setMeta(externalMarkdownPatchMeta, true));
            view.dispatch(view.state.tr.setMeta(externalMarkdownPatchMeta, true));
          });
      });
      const before = markdown(editor);
      await waitFor(() =>
        expect(screen.getAllByText(/Вставка изображения отменена после изменения записи или прав/)).toHaveLength(1),
      );
      pending.resolve("/api/images/interrupted");
      await pending.promise;
      await new Promise((resolve) => setTimeout(resolve, 250));
      expect(markdown(editor)).toBe(before);
      expect(onDirty).not.toHaveBeenCalled();
      expect(onChange).not.toHaveBeenCalled();
      expect(screen.getAllByText(/Вставка изображения отменена после изменения записи или прав/)).toHaveLength(1);
    },
  );

  it("inserts a writable file drop once at its original mapped anchor while preserving text", async () => {
    vi.stubGlobal("DragEvent", MouseEvent);
    const pending = deferred<string>();
    const { editor } = await createEditor("Original", () => pending.promise);
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      vi.spyOn(view, "posAtCoords").mockReturnValue({ pos: 9, inside: -1, affinity: 0 });
      const event = new MouseEvent("drop", { bubbles: true, cancelable: true }) as DragEvent;
      Object.defineProperty(event, "dataTransfer", {
        value: clipboardData([new File(["png"], "image.png", { type: "image/png" })]),
      });
      expect(view.someProp("handleDrop", (handler) => handler(view, event, Slice.empty, false))).toBe(true);
      view.dispatch(view.state.tr.insertText("New ", 1));
    });
    pending.resolve("/api/images/drop");
    await waitFor(() => expect(markdown(editor)).toContain("/api/images/drop"));
    expect(markdown(editor)).toContain("New Original");
    expect(markdown(editor).match(/!\[\]/g)).toHaveLength(1);
    expect(document.querySelector(".image-upload-placeholder")).toBeNull();
  });

  it("ED-04 releases navigation protection on destroy even when the request never settles", async () => {
    const { editor } = await createEditor("Original", () => new Promise<string>(() => {}));
    paste(editor, clipboardData([new File(["png"], "image.png", { type: "image/png" })]));
    const before = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(before);
    expect(before.defaultPrevented).toBe(true);
    editors.splice(editors.indexOf(editor), 1);
    await editor.destroy();
    const after = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
  });

  it.each(["readonly-resume", "cancel-navigation"])("ED-06 fences a dropped image after %s", async (action) => {
    vi.stubGlobal("DragEvent", MouseEvent);
    const pending = deferred<string>();
    const { editor } = await createEditor("Original", () => pending.promise);
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      vi.spyOn(view, "posAtCoords").mockReturnValue({ pos: 1, inside: -1, affinity: 0 });
      const event = new MouseEvent("drop", { bubbles: true, cancelable: true }) as DragEvent;
      Object.defineProperty(event, "dataTransfer", {
        value: clipboardData([new File(["png"], "image.png", { type: "image/png" })]),
      });
      expect(view.someProp("handleDrop", (handler) => handler(view, event, Slice.empty, false))).toBe(true);
    });
    if (action === "readonly-resume") {
      editor.setReadonly(true);
      editor.setReadonly(false);
    } else {
      vi.spyOn(window, "confirm").mockReturnValue(true);
      expect(confirmImageUploadNavigation()).toBe(true);
    }
    const before = markdown(editor);
    pending.resolve("/api/images/stale-drop");
    await pending.promise;
    await Promise.resolve();
    await Promise.resolve();
    expect(markdown(editor)).toBe(before);
    expect(markdown(editor)).not.toContain("stale-drop");
  });

  it("ED-04 keeps a pending image and its editor when leaving is declined", async () => {
    const pending = deferred<string>();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const { editor } = await createEditor("Original", () => pending.promise);
    paste(editor, clipboardData([new File(["png"], "image.png", { type: "image/png" })]));
    const link = document.createElement("a");
    link.href = "/notes/another";
    document.body.append(link);
    roots.push(link);
    const leave = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    link.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(true);
    expect(confirm).toHaveBeenCalledOnce();
    expect(document.querySelector(".image-upload-placeholder")).not.toBeNull();
    pending.resolve("/api/images/kept");
    await waitFor(() => expect(markdown(editor)).toContain("/api/images/kept"));
    expect(markdown(editor)).toContain("Original");
  });

  it("ED-04 explicitly cancels pending insertions before accepting navigation", async () => {
    await mountToaster();
    const pending = deferred<string>();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const { editor } = await createEditor("Original", () => pending.promise);
    paste(editor, clipboardData([new File(["png"], "image.png", { type: "image/png" })]));
    const link = document.createElement("a");
    link.href = "/notes/another";
    // The application navigation consumes the accepted click.
    link.addEventListener("click", (event) => event.preventDefault());
    document.body.append(link);
    roots.push(link);
    link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    expect(confirm).toHaveBeenCalledOnce();
    expect(document.querySelector(".image-upload-placeholder")).toBeNull();
    pending.resolve("/api/images/cancelled");
    await pending.promise;
    await Promise.resolve();
    expect(markdown(editor).trim()).toBe("Original");
    expect(screen.queryByText(/Вставка изображения отменена после изменения записи или прав/)).toBeNull();
  });

  it("ED-04 protects native closing only while an image insertion is pending", async () => {
    const pending = deferred<string>();
    const { editor } = await createEditor("Original", () => pending.promise);
    paste(editor, clipboardData([new File(["png"], "image.png", { type: "image/png" })]));
    const before = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(before);
    expect(before.defaultPrevented).toBe(true);
    pending.resolve("/api/images/finished");
    await waitFor(() => expect(markdown(editor)).toContain("/api/images/finished"));
    const after = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
  });

  it("ED-06 never revives an upload after writable permission is restored", async () => {
    const pending = deferred<string>();
    const { editor } = await createEditor("Original", () => pending.promise);
    paste(editor, clipboardData([new File(["png"], "image.png", { type: "image/png" })]));
    editor.setReadonly(true);
    editor.setReadonly(false);
    insertAtCaret(editor, "New ");
    const before = markdown(editor);
    pending.resolve("/api/images/stale-session");
    await pending.promise;
    await Promise.resolve();
    expect(markdown(editor)).toBe(before);
    expect(markdown(editor)).not.toContain("stale-session");
  });

  it("ED-01 cancels a deleted whole-document target and preserves subsequent replacement text", async () => {
    const pending = deferred<string>();
    const { editor } = await createEditor("Original", () => pending.promise);
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc)));
    });
    paste(editor, clipboardData([new File(["png"], "image.png", { type: "image/png" })]));
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.deleteSelection());
      view.dispatch(view.state.tr.insertText("NEW"));
    });
    pending.resolve("/api/images/cancelled");
    await waitFor(() => expect(document.querySelector(".image-upload-placeholder")).toBeNull());
    expect(markdown(editor).trim()).toBe("NEW");
  });
  it("ED-05 persists HTML image fallbacks in order with formatting and Undo/Redo", async () => {
    const upload = vi.fn(async () => null);
    const { editor } = await createEditor("Anchor", upload);
    setCaret(editor, "Anchor", 6);
    paste(
      editor,
      clipboardData([], {
        html: '<p><strong>Alpha</strong></p><img src="https://example.invalid/image" alt="Beta"><p>Gamma <a href="https://example.invalid/report"><img alt="Delta" src="/missing"></a> End</p>',
      }),
    );
    const saved = markdown(editor);
    expect(saved).toMatch(/Anchor[\s\S]*\*\*Alpha\*\*[\s\S]*Beta[\s\S]*Gamma[\s\S]*Delta[\s\S]*End/);
    expect(saved).not.toContain("/missing");
    expect(saved).not.toContain("example.invalid/image");
    expect(upload).not.toHaveBeenCalled();
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      undo(view.state, view.dispatch);
    });
    expect(markdown(editor).trim()).toBe("Anchor");
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      redo(view.state, view.dispatch);
    });
    expect(markdown(editor)).toBe(saved);
    expect(markdown((await createEditor(saved, upload)).editor)).toBe(saved);
  });
  it.each(["replace", "inside", "start", "end", "format"] as const)(
    "ED-01 preserves new text when the pending selection changes: %s",
    async (change) => {
      const pending = deferred<string>();
      const { editor } = await createEditor("before OLD after", () => pending.promise);
      editor.editor.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 8, 11)));
      });
      paste(editor, clipboardData([new File(["png"], "image.png", { type: "image/png" })]));
      editor.editor.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        if (change === "format") {
          view.dispatch(closeHistory(view.state.tr).addMark(8, 11, view.state.schema.marks.strong.create()));
          return;
        }
        const [from, to] =
          change === "replace" ? [8, 11] : change === "inside" ? [9, 9] : change === "start" ? [8, 8] : [11, 11];
        view.dispatch(closeHistory(view.state.tr).insertText("NEW", from, to));
      });
      const authored =
        change === "format"
          ? "**OLD**"
          : change === "replace"
            ? "NEW"
            : change === "inside"
              ? "ONEWLD"
              : change === "start"
                ? "NEWOLD"
                : "OLDNEW";
      pending.resolve("/api/images/uploaded");
      await waitFor(() => expect(markdown(editor)).toContain("![](/api/images/uploaded)"));
      expect(markdown(editor)).toContain(authored);
      expect(markdown(editor)).toContain("before");
      expect(markdown(editor)).toContain("after");
      editor.editor.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        expect(undo(view.state, view.dispatch)).toBe(true);
      });
      expect(markdown(editor)).toContain(authored);
      expect(markdown(editor)).not.toContain("/api/images/uploaded");
      editor.editor.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        expect(redo(view.state, view.dispatch)).toBe(true);
      });
      expect(markdown(editor)).toContain(authored);
      expect(markdown(editor).match(/!\[\]/g)).toHaveLength(1);
    },
  );

  it("ED-01 replaces an untouched selection after edits outside it", async () => {
    const pending = deferred<string>();
    const { editor } = await createEditor("before OLD after", () => pending.promise);
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 8, 11)));
    });
    paste(editor, clipboardData([new File(["png"], "image.png", { type: "image/png" })]));
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.insertText("!", 17).insertText("NEW ", 1));
    });
    pending.resolve("/api/images/uploaded");
    await waitFor(() => expect(markdown(editor)).toContain("/api/images/uploaded"));
    expect(markdown(editor)).toContain("NEW before");
    expect(markdown(editor)).toContain("after!");
    expect(markdown(editor)).not.toContain("OLD");
  });

  it.each(["escape", "delete", "undo", "readonly"] as const)(
    "ED-01 cancels a pending upload on %s without deleting later edits",
    async (cancel) => {
      const pending = deferred<string>();
      const { editor } = await createEditor("before OLD after\n\nTail", () => pending.promise);
      setCaret(editor, "before", 3);
      paste(editor, clipboardData([new File(["png"], "image.png", { type: "image/png" })]));
      if (cancel === "readonly") editor.setReadonly(true);
      editor.editor.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        if (cancel === "escape") view.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        if (cancel === "delete") view.dispatch(view.state.tr.delete(0, 18));
        if (cancel === "undo") {
          view.dispatch(closeHistory(view.state.tr).insertText("!", 1));
          undo(view.state, view.dispatch);
        }
      });
      const before = markdown(editor);
      pending.resolve("/api/images/cancelled");
      await waitFor(() => expect(document.querySelector(".image-upload-placeholder")).toBeNull());
      expect(markdown(editor)).toBe(before);
      expect(markdown(editor)).toContain("Tail");
    },
  );

  it("ED-01 keeps simultaneous paste operations independent when they finish in reverse order", async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    const { editor } = await createEditor("First\n\nSecond", (file) =>
      file.name === "first.png" ? first.promise : second.promise,
    );
    setCaret(editor, "First", 5);
    paste(editor, clipboardData([new File(["png"], "first.png", { type: "image/png" })]));
    setCaret(editor, "Second", 6);
    paste(editor, clipboardData([new File(["png"], "second.png", { type: "image/png" })]));
    second.resolve("/api/images/second");
    await waitFor(() => expect(markdown(editor)).toContain("/api/images/second"));
    first.resolve("/api/images/first");
    await waitFor(() => expect(markdown(editor)).toContain("/api/images/first"));
    expect(markdown(editor)).toMatch(/First[\s\S]*images\/first[\s\S]*Second[\s\S]*images\/second/);
    expect(markdown(editor).match(/!\[\]/g)).toHaveLength(2);
    expect(document.querySelector(".image-upload-placeholder")).toBeNull();
  });
  it("FREE preserves existing image nodes and Markdown when the locked menu item runs", async () => {
    const upload = vi.fn().mockResolvedValue(null);
    const { editor } = await createEditor(
      "Before\n\n![Existing](/api/images/existing)\n\nAfter",
      upload,
      vi.fn(),
      () => false,
    );
    const before = markdown(editor);
    const required = vi.fn();
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      expect(view.state.schema.nodes["image-block"]).toBeDefined();
      const images: string[] = [];
      view.state.doc.descendants((node) => {
        if (node.type.name === "image-block") images.push(node.attrs.src);
      });
      expect(images).toEqual(["/api/images/existing"]);
      const item = getGroups("", { canCreateImage: () => false, onImageEntitlementRequired: required }, ctx)
        .groups.flatMap((group) => group.items)
        .find((item) => item.key === "image")!;
      item.onRun?.(ctx);
    });
    expect(required).toHaveBeenCalledOnce();
    expect(markdown(editor)).toBe(before);
    expect(upload).not.toHaveBeenCalled();
  });

  it("prioritizes a PNG file over simultaneous HTML/text and keeps its asynchronous insertion anchor", async () => {
    const pending = deferred<string>();
    const upload = vi.fn(() => pending.promise);
    const { editor, onUploadStart } = await createEditor("ДоПосле\n\nХвост", upload);
    const file = new File(["png"], "screenshot.png", { type: "image/png" });

    setCaret(editor, "ДоПосле", 2);
    expect(
      paste(
        editor,
        clipboardData([file], {
          html: '<p><img src="data:image/png;base64,AAAA"></p>',
          text: "fallback text",
        }),
      ),
    ).toBe(true);

    expect(upload).toHaveBeenCalledWith(file);
    expect(onUploadStart).toHaveBeenCalledOnce();
    const placeholder = document.querySelector(".image-upload-placeholder");
    expect(placeholder).toHaveAttribute("role", "status");
    expect(placeholder).toHaveTextContent("Загрузка изображения…");
    await waitFor(() => {
      expect(placeholder?.querySelector("[data-slot='spinner']")).toHaveAttribute("aria-hidden", "true");
    });
    expect(placeholder?.querySelector("[role='status'], [aria-label='Loading']")).toBeNull();

    // Typing at the original caret must stay after the reserved image slot.
    insertAtCaret(editor, "Новый");
    // Moving elsewhere while upload is pending must not move that slot.
    setCaret(editor, "Хвост", "Хвост".length);
    insertAtCaret(editor, "!");

    const src = "/api/images/123e4567-e89b-42d3-a456-426614174000";
    pending.resolve(src);
    await waitFor(() => expect(markdown(editor)).toContain(`![](${src})`));

    expect(markdown(editor).trimEnd()).toBe(`До\n\n![](${src})\n\nНовыйПосле\n\nХвост!`);
    expect(markdown(editor)).not.toMatch(/(?:data:image\/|blob:)/);
    expect(markdown(editor)).not.toContain("fallback");
    expect(document.querySelector(".image-upload-placeholder")).toBeNull();
    expect(placeholder?.querySelector("svg")).toBeNull();
  });

  it("unmounts the upload spinner and preserves the widget cleanup callback when the editor is destroyed", async () => {
    const { editor } = await createEditor(
      "Текст",
      vi.fn(async () => null),
    );
    const destroy = vi.fn();
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      const decoration = ctx.get(uploadConfig.key).uploadWidgetFactory(1, { destroy });
      const decorations = DecorationSet.create(view.state.doc, [decoration]);
      view.setProps({ decorations: () => decorations });
    });

    const placeholder = document.querySelector(".image-upload-placeholder");
    await waitFor(() => expect(placeholder?.querySelector("svg[data-slot='spinner']")).not.toBeNull());
    editors.splice(editors.indexOf(editor), 1);
    await editor.destroy();

    expect(destroy).toHaveBeenCalledExactlyOnceWith(placeholder);
    expect(placeholder?.querySelector("svg")).toBeNull();
    expect(document.querySelector(".image-upload-placeholder")).toBeNull();
  });

  it("uploads JPEG and WebP clipboard files in their original order as separate image blocks", async () => {
    const firstSrc = "/api/images/223e4567-e89b-42d3-a456-426614174000";
    const secondSrc = "/api/images/323e4567-e89b-42d3-a456-426614174000";
    const upload = vi.fn(async (file: File) => (file.name === "first.jpg" ? firstSrc : secondSrc));
    const { editor, onUploadStart } = await createEditor("Перед", upload);
    const jpeg = new File(["jpeg"], "first.jpg", { type: "image/jpeg" });
    const webp = new File(["webp"], "second.webp", { type: "image/webp" });

    setCaret(editor, "Перед", "Перед".length);
    expect(paste(editor, clipboardData([jpeg, webp]))).toBe(true);

    await waitFor(() => expect(markdown(editor)).toContain(`![](${secondSrc})`));
    expect(upload.mock.calls.map(([file]) => file)).toEqual([jpeg, webp]);
    expect(onUploadStart).toHaveBeenCalledOnce();
    expect(markdown(editor).trimEnd()).toBe(`Перед\n\n![](${firstSrc})\n\n![](${secondSrc})`);
  });

  it("removes the loading placeholder and preserves document content after an upload error", async () => {
    const pending = deferred<string>();
    const upload = vi.fn(() => pending.promise);
    const { editor } = await createEditor("Целый текст", upload);
    const file = new File(["broken"], "broken.png", { type: "image/png" });

    setCaret(editor, "Целый текст", 5);
    expect(paste(editor, clipboardData([file]))).toBe(true);
    expect(document.querySelector(".image-upload-placeholder")).not.toBeNull();
    pending.reject(new Error("upload failed"));

    await waitFor(() => {
      expect(document.querySelector(".image-upload-placeholder")).toBeNull();
    });
    expect(markdown(editor).trimEnd()).toBe("Целый текст");

    insertAtCaret(editor, "!");
    expect(markdown(editor).trimEnd()).toBe("Целый! текст");
  });

  it("leaves plain-text and normalized HTML paste on the existing clipboard path", async () => {
    const upload = vi.fn(async () => "/api/images/unexpected");
    const { editor } = await createEditor("Начало", upload);

    setCaret(editor, "Начало", "Начало".length);
    expect(paste(editor, clipboardData([], { text: " обычный текст" }))).toBe(true);
    expect(markdown(editor).trimEnd()).toBe("Началообычный текст");

    setCaret(editor, "обычный текст", "обычный текст".length);
    expect(
      paste(
        editor,
        clipboardData([], {
          html: '<span style="font-weight: 700; color: red"> жирный</span>',
          text: " жирный",
        }),
      ),
    ).toBe(true);
    expect(markdown(editor).trimEnd()).toBe("Началообычный текст **жирный**");
    expect(upload).not.toHaveBeenCalled();
  });
});
