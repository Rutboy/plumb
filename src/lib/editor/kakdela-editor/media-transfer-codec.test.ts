import { editorViewCtx } from "@milkdown/kit/core";
import { Plugin } from "@milkdown/kit/prose/state";
import { collectNoteFileReferences } from "@/lib/note-files/markdown";
import { afterEach, expect, it, vi } from "vitest";
import { KakDelaEditorBuilder } from "./core";
import { audioRemarkPlugin, audioSchema } from "./feature/audio";
import { imageBlockSchema, remarkImageBlockPlugin } from "./feature/image-block/schema";
import { editorTaskBindings } from "./feature/list-item/tasks";
import { noteFileRemarkPlugin, noteFileSchema } from "./feature/note-file/schema";
import { beginMediaTransfer, mediaHostCtx, mediaTransferPlugin } from "./media-transfer";
import { configureReliableImageBlockSchema, configureReliableImageClipboardSchema } from "../milkdown-reliability";

// KakDela's codec fixtures exercise the same placement rules in a detached
// document. Plumb applies completions in the owning live editor and cancels
// pending transfers at teardown; no detached renderer is needed.
const editors: KakDelaEditorBuilder[] = [];
const file = new File(["synthetic content"], "План [R3].pdf", { type: "application/pdf" });
const assetId = "97669c50-65a0-4c94-b736-7273c13f3c07";
const receipt = JSON.stringify({ assetId, name: file.name, byteSize: file.size });

afterEach(async () => {
  await Promise.all(editors.splice(0).map((editor) => editor.destroy()));
});

async function setup(markdown: string) {
  const taskId = "11111111-1111-4111-8111-111111111111";
  const editor = new KakDelaEditorBuilder({
    root: document.createElement("div"),
    defaultValue: markdown,
    tasks: { getBindings: () => [{ id: taskId, ordinal: 0 }] },
  });
  editors.push(editor);
  editor.editor
    .use(
      [
        imageBlockSchema,
        remarkImageBlockPlugin,
        noteFileSchema,
        noteFileRemarkPlugin,
        audioSchema,
        audioRemarkPlugin,
        mediaTransferPlugin,
      ].flat(),
    )
    .config((ctx) => {
      configureReliableImageBlockSchema(ctx);
      configureReliableImageClipboardSchema(ctx);
      ctx.inject(mediaHostCtx, {
        detached: (_snapshot, transfers) => transfers.forEach((transfer) => transfer.cancel()),
      });
    });
  await editor.create();
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  return { editor, view, taskId };
}

it("applies an active placement without losing text, task identity, or a cancelled selection", async () => {
  const { editor, view, taskId } = await setup("Before OLD after\n\n- [ ] Keep task");
  const original = view.state.doc;
  const selection = beginMediaTransfer(view, { kind: "images", from: 8, to: 11 })!;
  selection.cancel();
  const position = original.firstChild!.nodeSize;
  const insertion = beginMediaTransfer(view, { kind: "images", from: position, to: position })!;
  const image = `/api/images/${assetId}`;
  await insertion.start([file], async () => image);
  expect(editor.getMarkdown()).toContain("Before OLD after");
  expect(editor.getMarkdown()).toContain("Keep task");
  expect(editor.getMarkdown()).toContain(image);
  expect(editorTaskBindings(view.state.doc)[0]?.id).toBe(taskId);
  expect(insertion.applied).toBe(true);
});

it("keeps chosen image order at a shared empty picker even when local completions arrive in reverse order", async () => {
  const { editor, view } = await setup("Before");
  const from = view.state.doc.content.size;
  view.dispatch(view.state.tr.insert(from, view.state.schema.nodes["image-block"].create()));
  const first = beginMediaTransfer(view, { kind: "images", from, to: from + 1 })!;
  const second = beginMediaTransfer(view, { kind: "images", from, to: from + 1 })!;
  let finishFirst!: (href: string) => void;
  const pending = new Promise<string>((resolve) => {
    finishFirst = resolve;
  });
  const firstCompletion = first.start([file], () => pending);
  await second.start([file], async () => "/api/images/second");
  finishFirst("/api/images/first");
  await firstCompletion;
  const markdown = editor.getMarkdown();
  expect(markdown).toContain("/api/images/first");
  expect(markdown).toContain("/api/images/second");
  expect(markdown.indexOf("/api/images/first")).toBeLessThan(markdown.indexOf("/api/images/second"));
});

it("keeps the file picker transient and attaches only at its matching anchor", async () => {
  const { editor, view } = await setup("До\n\nПосле");
  const before = editor.getMarkdown();
  const from = view.state.doc.firstChild!.nodeSize;
  view.dispatch(view.state.tr.insert(from, view.state.schema.nodes["note-file"].create({ uploadAnchor: "picker-a" })));
  expect(editor.getMarkdown()).toBe(before);

  const mismatch = beginMediaTransfer(view, { kind: "file", from, to: from + 1, src: "", occurrenceId: "other" })!;
  await mismatch.start([file], async () => receipt);
  expect(mismatch.applied).toBe(false);
  expect(mismatch.state).toBe("cancelled");
  expect(editor.getMarkdown()).toBe(before);

  const matching = beginMediaTransfer(view, { kind: "file", from, to: from + 1, src: "", occurrenceId: "picker-a" })!;
  await matching.start([file], async () => receipt);
  expect(collectNoteFileReferences(editor.getMarkdown())).toEqual([
    { href: `/api/note-files/${assetId}`, id: assetId, name: file.name },
  ]);
  expect(editor.getMarkdown()).toMatch(/^До\n\n[\s\S]+\n\nПосле\n?$/);
});

it("reuses the imported file if the document initially rejects its completion", async () => {
  const { editor, view } = await setup("");
  view.dispatch(
    view.state.tr.replaceWith(
      0,
      view.state.doc.content.size,
      view.state.schema.nodes["note-file"].create({ uploadAnchor: "picker-a" }),
    ),
  );
  const transfer = beginMediaTransfer(view, { kind: "file", from: 0, to: 1, src: "", occurrenceId: "picker-a" })!;
  let accept = false;
  const veto = new Plugin({
    filterTransaction: (transaction) => accept || !transaction.getMeta("media-transfer-completed"),
  });
  view.updateState(view.state.reconfigure({ plugins: [...view.state.plugins, veto] }));
  const send = vi.fn(async () => receipt);
  await transfer.start([file], send);
  expect(transfer.state).toBe("failed");
  expect(transfer.applied).toBe(false);
  expect(transfer.files).toEqual([file]);
  expect(editor.getMarkdown().trim()).toBe("");
  accept = true;
  transfer.retry();
  await vi.waitFor(() => expect(transfer.state).toBe("done"));
  expect(send).toHaveBeenCalledOnce();
  expect(transfer.applied).toBe(true);
  expect(collectNoteFileReferences(editor.getMarkdown())).toEqual([
    { href: `/api/note-files/${assetId}`, id: assetId, name: file.name },
  ]);
});

it("retrieves only failed files on retry and keeps the selected order", async () => {
  const { editor, view } = await setup("First paragraph");
  const position = view.state.doc.content.size;
  const transfer = beginMediaTransfer(view, { kind: "images", from: position, to: position })!;
  const files = [new File(["first"], "first.png"), new File(["second"], "second.png")];
  const send = vi.fn(async (value: File) => {
    if (value.name === "second.png" && send.mock.calls.length === 2) throw new Error("storage offline");
    return `/api/images/${value.name}`;
  });
  await transfer.start(files, send);
  expect(transfer.state).toBe("failed");
  expect(editor.getMarkdown()).not.toContain("/api/images/");
  transfer.retry();
  await vi.waitFor(() => expect(transfer.state).toBe("done"));
  expect(send.mock.calls.map(([value]) => value.name)).toEqual(["first.png", "second.png", "second.png"]);
  expect(editor.getMarkdown().match(/\/api\/images\/[\w.]+/g)).toEqual([
    "/api/images/first.png",
    "/api/images/second.png",
  ]);
});

it("never attaches to a matching neighbour when a target block is replaced during import", async () => {
  const { editor, view } = await setup("Before\n\nAfter");
  const from = view.state.doc.firstChild!.nodeSize;
  const createPicker = () => view.state.schema.nodes["note-file"].create({ uploadAnchor: "picker-a" });
  view.dispatch(view.state.tr.insert(from, [createPicker(), createPicker()]));
  const transfer = beginMediaTransfer(view, { kind: "file", from, to: from + 1, src: "", occurrenceId: "picker-a" })!;
  let complete!: (value: string) => void;
  const transport = new Promise<string>((resolve) => {
    complete = resolve;
  });
  const result = transfer.start([file], () => transport);
  view.dispatch(view.state.tr.delete(from, from + 1));
  expect(transfer.state).toBe("cancelled");
  expect(transfer.targetChanged).toBe(true);
  expect(transfer.transportPending).toBe(true);
  complete(receipt);
  await result;
  await vi.waitFor(() => expect(transfer.transportPending).toBe(false));
  expect(collectNoteFileReferences(editor.getMarkdown())).toEqual([]);
  expect(editor.getMarkdown()).toContain("After");
});

it("serializes a document containing only an empty picker as empty Markdown", async () => {
  const { editor, view } = await setup("");
  view.dispatch(
    view.state.tr.replaceWith(0, view.state.doc.content.size, view.state.schema.nodes["note-file"].create()),
  );
  expect(editor.getMarkdown().trim()).toBe("");
});

it.each(["Before\n\nAfter", ""])(
  "keeps an empty audio picker out of Markdown for %j before an active recording completes",
  async (before) => {
    const { editor, view } = await setup(before);
    const from = before ? view.state.doc.firstChild!.nodeSize : 0;
    const to = before ? from : view.state.doc.content.size;
    view.dispatch(view.state.tr.replaceWith(from, to, view.state.schema.nodes["audio-block"].create()));
    expect(editor.getMarkdown().trim()).toBe(before);
    const asset = "/api/audio/11111111-1111-4111-8111-111111111111";
    const occurrenceId = "22222222-2222-4222-8222-222222222222";
    const recording = beginMediaTransfer(view, { kind: "audio", from, to: from + 1, src: "", occurrenceId })!;
    await recording.start([file], async () => asset);
    expect(editor.getMarkdown().trim().split("\n\n")).toEqual(
      before ? ["Before", expect.stringContaining(asset), "After"] : [expect.stringContaining(asset)],
    );
    expect(editor.getMarkdown()).toContain(occurrenceId);
  },
);
