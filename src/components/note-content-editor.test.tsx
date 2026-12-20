import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MarkdownEditor } from "@/components/markdown-editor";
import { NoteContentEditor } from "@/components/note-content-editor";
import { createMarkdownPersistenceController } from "@/lib/editor/milkdown-reliability";

const captured = vi.hoisted(() => ({ editor: undefined as ComponentProps<typeof MarkdownEditor> | undefined }));
vi.mock("@/components/markdown-editor", () => ({
  MarkdownEditor(editor: ComponentProps<typeof MarkdownEditor>) {
    captured.editor = editor;
    return <div />;
  },
}));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const file = new File(["image"], "photo.png", { type: "image/png" });
const initialValue = "![Existing](/api/images/existing)";

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  captured.editor = undefined;
  vi.unstubAllGlobals();
});

function renderEditor(uploadImage = vi.fn(), onChange = vi.fn()) {
  const create = vi.fn<ComponentProps<typeof NoteContentEditor>["create"]>();
  return {
    async render(readOnly = false) {
      await act(async () =>
        root.render(
          <NoteContentEditor
            language="ru"
            initialValue={initialValue}
            label="Заметки"
            readOnly={readOnly}
            create={create}
            onChange={onChange}
            onReady={() => {}}
            onError={() => {}}
            onDestroy={() => {}}
            uploadImage={uploadImage}
          />,
        ),
      );
      captured.editor?.create(container, createMarkdownPersistenceController(initialValue), "desktop");
      return create.mock.lastCall![3];
    },
    uploadImage,
    onChange,
  };
}

it("ED-05 explains an HTML image fallback once and offers file import without starting an upload", async () => {
  const content = renderEditor();
  const editor = await content.render();
  act(() => editor.onImagePasteFallback(3));
  expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(container.querySelector('[role="alert"]')).toHaveTextContent("На их месте сохранены описания");
  expect(container.querySelector('[role="alert"]')).toHaveTextContent("меню «Изображение»");
  expect(content.uploadImage).not.toHaveBeenCalled();
});

it("enables local image import and keeps read-only controls inactive", async () => {
  const content = renderEditor(vi.fn().mockResolvedValue("/api/images/local"));
  const editor = await content.render();
  expect(editor.images.canCreate?.()).toBe(true);
  await act(async () => expect(await editor.images.upload(file)).toBe("/api/images/local"));
  expect(container.querySelector('[role="dialog"]')).toBeNull();
  expect(captured.editor?.initialValue).toBe(initialValue);
  expect(content.onChange).not.toHaveBeenCalled();

  const readOnly = await content.render(true);
  expect(readOnly.images.canCreate?.()).toBe(false);
  expect(captured.editor?.initialValue).toBe(initialValue);
  await act(async () => expect(await readOnly.images.upload(file)).toBeNull());
  expect(content.uploadImage).toHaveBeenCalledOnce();
});

it("clears failed or aborted image uploads without changing the note", async () => {
  const upload = vi
    .fn()
    .mockRejectedValueOnce(new Error("local file error"))
    .mockRejectedValueOnce(new DOMException("", "AbortError"));
  const content = renderEditor(upload);
  const editor = await content.render();
  await act(async () => expect(editor.images.upload(file)).rejects.toThrow("local file error"));
  expect(container.querySelector('[role="alert"]')).toHaveTextContent("Не удалось добавить изображение");
  act(() => editor.images.onUploadStart?.());
  await act(async () => expect(editor.images.upload(file)).rejects.toThrow());
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.querySelector('[role="status"]')).toBeNull();
  expect(content.onChange).not.toHaveBeenCalled();
});

it("keeps an earlier file error visible when a later file in the same batch succeeds", async () => {
  let finishSecond!: (href: string) => void;
  const secondFile = new Promise<string>((resolve) => {
    finishSecond = resolve;
  });
  const upload = vi.fn().mockRejectedValueOnce(new Error("local file error")).mockReturnValueOnce(secondFile);
  const content = renderEditor(upload);
  const editor = await content.render();
  let first!: Promise<unknown>;
  let second!: Promise<string | null>;
  act(() => {
    editor.images.onUploadStart?.();
    first = editor.images.upload(file).catch((error: unknown) => error);
    second = editor.images.upload(file);
  });
  expect(container.querySelector('[role="status"]')).toHaveTextContent("Загружаем изображения: 2");
  await act(async () => expect(await first).toEqual(new Error("local file error")));
  expect(container.querySelector('[role="status"]')).toHaveTextContent("Загружаем изображение…");
  expect(container.querySelector('[role="alert"]')).toHaveTextContent("Не удалось добавить изображение");
  await act(async () => {
    finishSecond("/api/images/local");
    expect(await second).toBe("/api/images/local");
  });
  expect(container.querySelector('[role="status"]')).toBeNull();
  expect(container.querySelector('[role="alert"]')).toHaveTextContent("Не удалось добавить изображение");
  expect(content.onChange).not.toHaveBeenCalled();
});
