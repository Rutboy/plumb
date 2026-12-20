import { afterEach, expect, it, vi } from "vitest";
import { editorViewCtx } from "@milkdown/kit/core";
import { KakDelaEditor } from "./editor";
import { uploadImageFiles } from "./feature/image-block/clipboard-paste";
import { configureReliableImageBlockSchema, configureReliableImageClipboardSchema } from "../milkdown-reliability";
import type { MediaTransfer, MediaTransferSnapshot } from "./media-transfer";
const editors: KakDelaEditor[] = [];
afterEach(async () => {
  await Promise.all(editors.splice(0).map((editor) => editor.destroy()));
  document.body.replaceChildren();
});
it("detaches mapped placements and completes without applying into another editor", async () => {
  let finish!: (value: string) => void;
  let snapshot: MediaTransferSnapshot | undefined,
    transfers: MediaTransfer[] = [];
  const a = new KakDelaEditor({
    root: document.body.appendChild(document.createElement("div")),
    initialValue: "Original",
    images: {
      enabled: true,
      upload: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    },
    mediaBackground: {
      detached(data, records) {
        snapshot = data;
        transfers = records;
      },
    },
    configure(ctx) {
      configureReliableImageBlockSchema(ctx);
      configureReliableImageClipboardSchema(ctx);
    },
  });
  await a.create();
  a.editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    uploadImageFiles(ctx, view, [new File(["x"], "image.png")], 9, 9);
    view.dispatch(view.state.tr.insertText("New ", 1));
  });
  await a.destroy();
  await vi.waitFor(() => expect(snapshot).toBeDefined());
  expect(snapshot!.markdown).toContain("New Original");
  expect(snapshot!.placements).toMatchObject([{ kind: "images", from: 13, to: 13 }]);
  const b = new KakDelaEditor({
    root: document.body.appendChild(document.createElement("div")),
    initialValue: "Other document",
  });
  editors.push(b);
  await b.create();
  finish("/api/images/11111111-1111-4111-8111-111111111111");
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(transfers[0]!.state).toBe("ready");
  expect(b.getMarkdown()).toContain("Other document");
  expect(b.getMarkdown()).not.toContain("/api/images/");
  // The host may handle a detached result, but it no longer has a live document.
  // Plumb's normal host cancels it rather than serializing a background update.
  expect(transfers[0]!.results).toEqual(["/api/images/11111111-1111-4111-8111-111111111111"]);
  expect(transfers[0]!.applied).toBe(false);
  transfers.forEach((record) => record.release());
});
it("keeps a failed detached original available for download/retry until explicit discard", async () => {
  let reject!: (reason: Error) => void;
  let records: MediaTransfer[] = [];
  const a = new KakDelaEditor({
    root: document.body.appendChild(document.createElement("div")),
    initialValue: "Original",
    images: {
      enabled: true,
      upload: () =>
        new Promise((_resolve, fail) => {
          reject = fail;
        }),
    },
    mediaBackground: {
      detached(_data, transfers) {
        records = transfers;
      },
    },
  });
  await a.create();
  const file = new File(["irrecoverable bytes"], "recording-image.png");
  a.editor.action((ctx) => uploadImageFiles(ctx, ctx.get(editorViewCtx), [file], 9, 9));
  await a.destroy();
  reject(new Error("quota"));
  await vi.waitFor(() => expect(records).toHaveLength(1));
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(records[0]!.state).toBe("failed");
  expect(records[0]!.files[0]).toBe(file);
  records[0]!.cancel();
  expect(records[0]!.files).toEqual([]);
});

it("cancels the local host transfer on teardown and ignores an import that resolves late", async () => {
  let resolve!: (href: string) => void;
  const promise = new Promise<string>((finish) => {
    resolve = finish;
  });
  const upload = vi.fn((_file: File, _signal?: AbortSignal) => promise);
  const detached = vi.fn((_snapshot: MediaTransferSnapshot, transfers: MediaTransfer[]) => {
    transfers.forEach((transfer) => transfer.cancel());
  });
  const source = new KakDelaEditor({
    root: document.body.appendChild(document.createElement("div")),
    initialValue: "Original",
    images: { enabled: true, upload },
    mediaBackground: { detached },
    configure(ctx) {
      configureReliableImageBlockSchema(ctx);
      configureReliableImageClipboardSchema(ctx);
    },
  });
  await source.create();
  source.editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    uploadImageFiles(
      ctx,
      view,
      [new File(["bytes"], "image.png")],
      view.state.doc.content.size,
      view.state.doc.content.size,
    );
  });
  await source.destroy();
  await vi.waitFor(() => expect(detached).toHaveBeenCalledOnce());
  expect(upload.mock.calls[0]?.[1]?.aborted).toBe(true);
  const transfer = detached.mock.calls[0]![1][0]!;
  expect(transfer.files).toEqual([]);
  const other = new KakDelaEditor({
    root: document.body.appendChild(document.createElement("div")),
    initialValue: "Other document",
  });
  editors.push(other);
  await other.create();
  resolve("/api/images/11111111-1111-4111-8111-111111111111");
  await promise;
  await Promise.resolve();
  expect(transfer.state).toBe("cancelled");
  expect(transfer.applied).toBe(false);
  expect(other.getMarkdown().trim()).toBe("Other document");
});
