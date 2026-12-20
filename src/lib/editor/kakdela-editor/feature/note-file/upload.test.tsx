import { setLanguage } from "@/i18n";
import { fireEvent, screen, waitFor } from "@testing-library/dom";
import { act } from "react";
import { editorViewCtx } from "@milkdown/kit/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { collectNoteFileReferences, formatNoteFileMarkdown } from "@/lib/note-files/markdown";
import { openBlockActions, runBlockAction } from "../block-edit/block-actions";
import { KakDelaEditor } from "../../editor";

beforeEach(() => {
  setLanguage("ru");
  Object.defineProperties(Range.prototype, {
    getClientRects: { configurable: true, value: () => [new DOMRect(0, 0, 10, 18)] },
    getBoundingClientRect: { configurable: true, value: () => new DOMRect(0, 0, 10, 18) },
  });
});
afterEach(() => setLanguage("en"));

it("cancels the picked file, retries an error and preserves the surrounding Markdown", async () => {
  const assetId = "97669c50-65a0-4c94-b736-7273c13f3c07";
  const file = new File(["synthetic"], "План.pdf");
  const receipt = { assetId, name: file.name, byteSize: file.size };
  const send = vi
    .fn<(file: File, signal: AbortSignal) => Promise<string>>()
    .mockImplementationOnce(
      (_input, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        }),
    )
    .mockRejectedValueOnce(new Error("Временная ошибка загрузки"))
    .mockResolvedValueOnce(JSON.stringify(receipt));
  const root = document.body.appendChild(document.createElement("div"));
  const editor = new KakDelaEditor({
    root,
    initialValue: "До загрузки",
    mediaBackground: { detached: () => undefined },
    noteFiles: {
      captureUpload: () => send,
      canUpload: () => true,
      confirmSave: async () => true,
      cachedMetadata: () => undefined,
      metadata: async () => new Map([[assetId, receipt]]),
    },
  });
  await editor.create();
  try {
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(
        view.state.tr.insert(view.state.doc.firstChild!.nodeSize, view.state.schema.nodes["note-file"].create()),
      );
    });
    const picker = await screen.findByLabelText("Выбрать файл", { selector: "input" });
    fireEvent.change(picker, { target: { files: [file] } });
    const cancel = await screen.findByRole("button", { name: "Отменить" });
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.insertText("Во время. ", 1));
    });
    fireEvent.click(cancel);
    await waitFor(() => expect(send.mock.calls[0]?.[1].aborted).toBe(true));
    expect(editor.getMarkdown().trim()).toBe("Во время. До загрузки");

    fireEvent.change(picker, { target: { files: [file] } });
    expect(await screen.findByRole("alert")).toHaveTextContent("Временная ошибка загрузки");
    expect(editor.getMarkdown().trim()).toBe("Во время. До загрузки");
    fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
    await screen.findByRole("button", { name: "Скачать" });
    expect(screen.getByTitle("План.pdf")).toBeInTheDocument();
    expect(screen.getByText(`PDF · ${file.size} Б`)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Скачать" })).toHaveAttribute("data-size", "icon");
    expect(editor.getMarkdown()).toContain("Во время. До загрузки");
    expect(editor.getMarkdown()).toContain(`/api/note-files/${assetId}`);
    expect(send).toHaveBeenCalledTimes(3);
  } finally {
    await editor.destroy();
    root.remove();
  }
});

it("duplicates a newly saved attachment without another save confirmation or metadata request", async () => {
  const assetId = "97669c50-65a0-4c94-b736-7273c13f3c07";
  const file = new File(["synthetic"], "Протокол.pdf");
  const receipt = { assetId, name: file.name, byteSize: file.size };
  let saved = false;
  const cached = new Map<string, typeof receipt>();
  const confirmSave = vi.fn(async () => {
    saved = true;
    return true;
  });
  const metadataRequest = vi.fn(async () => {
    if (saved) cached.set(assetId, receipt);
    return cached;
  });
  const upload = vi.fn(async () => JSON.stringify(receipt));
  const root = document.body.appendChild(document.createElement("div"));
  const editor = new KakDelaEditor({
    root,
    initialValue: "Протокол встречи",
    mediaBackground: { detached: () => undefined },
    noteFiles: {
      captureUpload: () => upload,
      canUpload: () => true,
      confirmSave,
      cachedMetadata: async () => cached,
      metadata: metadataRequest,
    },
  });
  await editor.create();
  try {
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.setProps({ handleScrollToSelection: () => true });
      view.dispatch(
        view.state.tr.insert(view.state.doc.firstChild!.nodeSize, view.state.schema.nodes["note-file"].create()),
      );
    });
    const picker = await screen.findByLabelText("Выбрать файл", { selector: "input" });
    fireEvent.change(picker, { target: { files: [file] } });
    await screen.findByRole("button", { name: "Скачать" });
    expect(confirmSave).toHaveBeenCalledTimes(1);
    expect(metadataRequest).toHaveBeenCalledTimes(1);

    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      expect(openBlockActions(view, "desktop", view.state.doc.firstChild!.nodeSize)).toBe(true);
      expect(runBlockAction(view, "duplicate")).toBe(true);
    });

    await waitFor(() => expect(screen.getAllByRole("button", { name: "Скачать" })).toHaveLength(2));
    expect(collectNoteFileReferences(editor.getMarkdown()).map((reference) => reference.id)).toEqual([
      assetId,
      assetId,
    ]);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(confirmSave).toHaveBeenCalledTimes(1);
    expect(metadataRequest).toHaveBeenCalledTimes(1);
  } finally {
    await editor.destroy();
    root.remove();
  }
});

it("resolves a template attachment in an unsaved journal day without committing the day", async () => {
  const assetId = "97669c50-65a0-4c94-b736-7273c13f3c07";
  const receipt = { assetId, name: "Протокол.pdf", byteSize: 64 };
  const markdown = `Текст шаблона\n\n${formatNoteFileMarkdown(assetId, receipt.name)}`;
  const confirmSave = vi.fn(async () => true);
  // The attachment is already in the local library. Unlike the cloud fixture,
  // looking up its metadata neither requires nor creates a journal record.
  const metadataRequest = vi.fn(async () => new Map([[assetId, receipt]]));
  const root = document.body.appendChild(document.createElement("div"));
  const editor = new KakDelaEditor({
    root,
    initialValue: markdown,
    noteFiles: {
      captureUpload: () => vi.fn(),
      canUpload: () => true,
      confirmSave,
      cachedMetadata: () => undefined,
      metadata: metadataRequest,
    },
  });
  await editor.create();
  try {
    await screen.findByRole("button", { name: "Скачать" });
    expect(confirmSave).not.toHaveBeenCalled();
    expect(metadataRequest).toHaveBeenCalledOnce();
    expect(editor.getMarkdown().trim()).toBe(markdown.trim());
  } finally {
    await editor.destroy();
    root.remove();
  }
});

it("does not confirm a file save after its card was removed while metadata was pending", async () => {
  const file = new File(["synthetic"], "Протокол.pdf");
  const receipt = { assetId: "97669c50-65a0-4c94-b736-7273c13f3c07", name: file.name, byteSize: file.size };
  let resolve!: (files: ReadonlyMap<string, typeof receipt>) => void;
  const pending = new Promise<ReadonlyMap<string, typeof receipt>>((finish) => {
    resolve = finish;
  });
  const cachedMetadata = vi.fn(() => pending);
  const confirmSave = vi.fn(async () => true);
  const metadata = vi.fn(async () => new Map([[receipt.assetId, receipt]]));
  const root = document.body.appendChild(document.createElement("div"));
  const editor = new KakDelaEditor({
    root,
    initialValue: "Протокол встречи",
    mediaBackground: { detached: () => undefined },
    noteFiles: {
      captureUpload: () => async () => JSON.stringify(receipt),
      canUpload: () => true,
      confirmSave,
      cachedMetadata,
      metadata,
    },
  });
  await editor.create();
  try {
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(
        view.state.tr.insert(view.state.doc.firstChild!.nodeSize, view.state.schema.nodes["note-file"].create()),
      );
    });
    const picker = await screen.findByLabelText("Выбрать файл", { selector: "input" });
    fireEvent.change(picker, { target: { files: [file] } });
    await waitFor(() => expect(cachedMetadata).toHaveBeenCalledTimes(1));
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      const position = view.state.doc.firstChild!.nodeSize;
      view.dispatch(view.state.tr.delete(position, position + 1));
    });
    await waitFor(() => expect(screen.queryByText("Проверяем вложение…")).not.toBeInTheDocument());
    await act(async () => {
      resolve(new Map());
      await pending;
    });
    expect(confirmSave).not.toHaveBeenCalled();
    expect(metadata).not.toHaveBeenCalled();
    expect(editor.getMarkdown().trim()).toBe("Протокол встречи");
  } finally {
    await editor.destroy();
    root.remove();
  }
});
