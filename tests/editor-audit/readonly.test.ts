import { editorViewCtx, remarkStringifyOptionsCtx } from "@milkdown/kit/core";
import { TextSelection } from "@milkdown/kit/prose/state";
import { expect, it, vi } from "vitest";
import { KakDelaEditor } from "@/lib/editor/kakdela-editor";
import {
  configureReliableImageBlockSchema,
  configureReliableImageClipboardSchema,
  createMarkdownPersistenceController,
  createReliableMarkdownListener,
} from "@/lib/editor/milkdown-reliability";
import { journalFixture } from "../fixtures/editor-audit/corpus";

it("ED-06: a pending image upload cannot mutate or publish a readonly document", async () => {
  const root = document.createElement("main");
  document.body.append(root);
  let finish!: (src: string) => void;
  const response = new Promise<string>((resolve) => {
    finish = resolve;
  });
  const onMarkdown = vi.fn();
  const onDirty = vi.fn();
  const upload = vi.fn(() => response);
  const editor = new KakDelaEditor({
    root,
    initialValue: journalFixture.delayedImage,
    images: { enabled: true, upload, canCreate: () => true },
    extensions: [
      createReliableMarkdownListener(createMarkdownPersistenceController(journalFixture.delayedImage), () => ({
        onChange: onMarkdown,
        onDirty,
      })),
    ],
    configure(ctx) {
      configureReliableImageClipboardSchema(ctx);
      configureReliableImageBlockSchema(ctx);
      ctx.update(remarkStringifyOptionsCtx, (options) => ({ ...options, resourceLink: true }));
    },
  });
  try {
    await editor.create();
    const before = editor.getMarkdown();
    const file = new File(["synthetic image upload handled by deferred fixture"], "audit.png", { type: "image/png" });
    const event = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, "clipboardData", {
      value: {
        items: [{ kind: "file", getAsFile: () => file }],
        files: [file],
        getData: () => "",
      },
    });
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 8, 11)));
      view.dom.dispatchEvent(event);
    });
    await vi.waitFor(() => expect(upload).toHaveBeenCalledWith(file));
    expect(root.querySelector(".image-upload-placeholder")).not.toBeNull();
    editor.setReadonly(true);
    expect(root.querySelector(".ProseMirror")?.getAttribute("contenteditable")).toBe("false");
    onMarkdown.mockClear();
    onDirty.mockClear();
    finish("/api/images/123e4567-e89b-42d3-a456-426614174002");
    await vi.waitFor(() => expect(root.querySelector(".image-upload-placeholder")).toBeNull());
    // Drain the 220 ms deferred persistence emission after the upload transaction.
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect.soft(editor.getMarkdown()).toBe(before);
    expect.soft(onDirty).not.toHaveBeenCalled();
    expect.soft(onMarkdown).not.toHaveBeenCalled();
  } finally {
    await editor.destroy();
    root.remove();
  }
});
