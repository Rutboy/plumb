import { schemaCtx } from "@milkdown/kit/core";
import type { Ctx } from "@milkdown/kit/ctx";
import { uploadConfig } from "@milkdown/kit/plugin/upload";
import { Fragment, Slice } from "@milkdown/kit/prose/model";
import { closeHistory, isHistoryTransaction } from "@milkdown/kit/prose/history";
import { externalMarkdownPatchMeta } from "@/lib/editor/transaction-meta";
import { readonlyPresentationKey } from "../../core/readonly";
import { registerImageUploadNavigation } from "../../image-upload-navigation";
import { notifyImageUploadInterrupted } from "./upload-feedback";
import { beginMediaTransfer, canContinueMedia, mediaTransportCtx, type MediaTransfer } from "../../media-transfer";
import { Plugin, PluginKey, type Transaction } from "@milkdown/kit/prose/state";
import { DecorationSet, type EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";

const supportedImageFilenamePattern = /\.(?:avif|gif|heic|heif|jpe?g|png|webp)$/i;

function isPotentialImageFile(file: File) {
  return file.type.startsWith("image/") || (file.type === "" && supportedImageFilenamePattern.test(file.name));
}

export function imageFiles(files: FileList | readonly File[] | null | undefined) {
  const images: File[] = [];
  if (!files) return images;

  for (let index = 0; index < files.length; index += 1) {
    const file = "item" in files ? files.item(index) : files[index];
    if (file && isPotentialImageFile(file)) images.push(file);
  }
  return images;
}

/**
 * Clipboard implementations expose copied image blobs through either `items`
 * or `files`. Prefer items when present because their order is the clipboard
 * order, and fall back to FileList for browsers that only populate `files`.
 */
export function clipboardImageFiles(clipboardData: DataTransfer | null | undefined) {
  if (!clipboardData) return [];

  const itemImages: File[] = [];
  for (let index = 0; index < clipboardData.items.length; index += 1) {
    const item = clipboardData.items[index];
    if (item?.kind !== "file") continue;
    const file = item.getAsFile();
    if (file && isPotentialImageFile(file)) itemImages.push(file);
  }
  return itemImages.length > 0 ? itemImages : imageFiles(clipboardData.files);
}

type PendingUpload = {
  id: symbol;
  from: number;
  to: number;
  transfer?: MediaTransfer;
  transfers?: MediaTransfer[];
};

type ClipboardImagePasteState = {
  decorations: DecorationSet;
  pending: PendingUpload[];
  interruption?: object;
};

type ClipboardImagePasteAction = {
  add?: PendingUpload;
  remove?: { id: symbol };
  cancel?: boolean;
};

const clipboardImagePasteKey = new PluginKey<ClipboardImagePasteState>("KAKDELA_CLIPBOARD_IMAGE_PASTE");

export function hasClipboardImageInRange(view: EditorView, from: number, to: number) {
  return clipboardImagePasteKey.getState(view.state)?.pending.some((upload) => upload.from <= to && upload.to >= from);
}

function mapPendingUpload(transaction: Transaction, pending: PendingUpload): PendingUpload | null {
  let { from, to } = pending;
  // Inspect each step in its own coordinate system. Once an edit touches the
  // selection, replacement intent is permanently reduced to an insertion point.
  for (const [index, map] of transaction.mapping.maps.entries()) {
    // Replacing the entire document removes the original structural anchor,
    // even though mapResult(0, -1) remains outside the deleted interval.
    let replacedDocument = false;
    const previousSize = transaction.docs[index].content.size;
    map.forEach((oldStart, oldEnd) => {
      if (oldStart === 0 && oldEnd > 0 && oldEnd >= previousSize) replacedDocument = true;
    });
    if (replacedDocument) return null;
    const start = map.mapResult(from, -1);
    const end = map.mapResult(to, 1);
    if (start.deletedAcross && (from === to || end.deletedAcross)) return null;
    let touched = false;
    if (from !== to)
      map.forEach((oldStart, oldEnd) => {
        if (oldStart <= to && oldEnd >= from) touched = true;
      });
    if (from !== to && !touched) {
      const next = transaction.docs[index + 1] ?? transaction.doc;
      touched = !transaction.docs[index].slice(from, to).eq(next.slice(start.pos, end.pos));
    }
    to = from === to || touched ? start.pos : end.pos;
    from = start.pos;
    if (from > to) return null;
  }
  return { ...pending, from, to };
}

export const clipboardImagePastePlugin = $prose(
  (ctx) =>
    new Plugin<ClipboardImagePasteState>({
      key: clipboardImagePasteKey,
      view(view) {
        const owner = view.dom.ownerDocument.defaultView;
        const unregister = owner
          ? registerImageUploadNavigation(owner, {
              pending: () => !view.isDestroyed && Boolean(clipboardImagePasteKey.getState(view.state)?.pending.length),
              canContinue: () => canContinueMedia(view),
              cancel: () => {
                if (!view.isDestroyed)
                  view.dispatch(
                    view.state.tr.setMeta(clipboardImagePasteKey, { cancel: true }).setMeta("addToHistory", false),
                  );
              },
            })
          : () => {};
        return {
          update(current, previous) {
            const state = clipboardImagePasteKey.getState(current.state);
            if (state?.interruption && state.interruption !== clipboardImagePasteKey.getState(previous)?.interruption)
              notifyImageUploadInterrupted();
          },
          destroy() {
            if (!canContinueMedia(view) && clipboardImagePasteKey.getState(view.state)?.pending.length)
              notifyImageUploadInterrupted();
            unregister();
          },
        };
      },
      state: {
        init: () => ({ decorations: DecorationSet.empty, pending: [] }),
        apply(transaction, previous) {
          let decorations = previous.decorations.map(transaction.mapping, transaction.doc);
          const completed = transaction.getMeta("media-transfer-completed") as { id: string } | undefined;
          let pending = previous.pending.flatMap((upload) => {
            if (completed && upload.transfer?.id === completed.id) return [];
            const mapped = mapPendingUpload(transaction, upload);
            return mapped ? [mapped] : [];
          });
          const action = transaction.getMeta(clipboardImagePasteKey) as ClipboardImagePasteAction | undefined;

          if (
            action?.cancel ||
            isHistoryTransaction(transaction) ||
            transaction.getMeta(externalMarkdownPatchMeta) ||
            transaction.getMeta(readonlyPresentationKey) === true
          ) {
            previous.pending.forEach((upload) => {
              upload.transfer?.cancel();
              upload.transfers?.forEach((transfer) => transfer.cancel());
            });
            const interrupted =
              previous.pending.length > 0 &&
              (transaction.getMeta(externalMarkdownPatchMeta) || transaction.getMeta(readonlyPresentationKey) === true);
            return {
              decorations: DecorationSet.empty,
              pending: [],
              interruption: interrupted ? {} : previous.interruption,
            };
          }

          if (action?.add) {
            const { uploadWidgetFactory } = ctx.get(uploadConfig.key);
            decorations = decorations.add(transaction.doc, [
              uploadWidgetFactory(action.add.from, { id: action.add.id }),
            ]);
            pending = [...pending, action.add];
          }
          if (action?.remove) {
            const removed = decorations.find(
              undefined,
              undefined,
              (spec: { id?: symbol }) => spec.id === action.remove?.id,
            );
            decorations = decorations.remove(removed);
            pending = pending.filter(({ id }) => id !== action.remove?.id);
          }

          // A mapped-out anchor must remove its widget even while the request is
          // still running. Decorations and upload state have the same lifetime.
          decorations = decorations.remove(
            decorations.find().filter((decoration) => !pending.some(({ id }) => id === decoration.spec.id)),
          );

          const lostAnchor = previous.pending.some(
            (upload) =>
              upload.id !== action?.remove?.id &&
              (!completed || upload.transfer?.id !== completed.id) &&
              !upload.transfers &&
              !pending.some((candidate) => candidate.id === upload.id),
          );
          return { decorations, pending, interruption: lostAnchor ? {} : previous.interruption };
        },
      },
      props: {
        handleKeyDown(view, event) {
          if (event.key !== "Escape" || !clipboardImagePasteKey.getState(view.state)?.pending.length) return false;
          view.dispatch(view.state.tr.setMeta(clipboardImagePasteKey, { cancel: true }).setMeta("addToHistory", false));
          return true;
        },
        decorations(state) {
          return clipboardImagePasteKey.getState(state)?.decorations ?? DecorationSet.empty;
        },
      },
    }),
);

function fileListFrom(files: readonly File[]): FileList {
  const list = [...files] as File[] & { item(index: number): File | null };
  list.item = (index) => list[index] ?? null;
  return list as unknown as FileList;
}

function removePendingUpload(view: EditorView, id: symbol) {
  if (view.isDestroyed || !clipboardImagePasteKey.getState(view.state)) return;
  view.dispatch(view.state.tr.setMeta(clipboardImagePasteKey, { remove: { id } }));
}

/**
 * Gives real clipboard image files priority over HTML/text while leaving every
 * non-image paste to Milkdown's existing clipboard and product handlers.
 */
export function pasteClipboardImages(ctx: Ctx, view: EditorView, event: ClipboardEvent): boolean {
  const files = clipboardImageFiles(event.clipboardData);
  if (files.length === 0) return false;
  if (!view.editable) return true;
  const html = event.clipboardData?.getData("text/html");
  if (html) {
    const template = view.dom.ownerDocument.createElement("template");
    template.innerHTML = html;
    // A bitmap from spreadsheets/web content is an alternate representation.
    // Keep the ordinary sanitized HTML pipeline for meaningful editable data.
    const structured = !!template.content.querySelector("table tr > th, table tr > td, [data-pm-slice]");
    template.content
      .querySelectorAll("script, style, link, meta, iframe, object, embed, img")
      .forEach((node) => node.remove());
    if (structured || template.content.textContent?.trim()) return false;
  }
  const { from, to } = view.state.selection;
  return uploadImageFiles(ctx, view, files, from, to);
}

/** File drops share the same session, cancellation and mapped-anchor contract. */
export function dropImageFiles(ctx: Ctx, view: EditorView, event: DragEvent): boolean {
  const files = imageFiles(event.dataTransfer?.files);
  if (!files.length) return false;
  if (!view.editable) return true;
  const position = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? view.state.selection.from;
  return uploadImageFiles(ctx, view, files, position, position);
}

export function uploadImageFiles(ctx: Ctx, view: EditorView, files: File[], from: number, to: number) {
  if (!view.editable || !files.length) return false;
  const id = Symbol("clipboard image upload");
  const node = view.state.doc.nodeAt(from);
  const transfer = beginMediaTransfer(
    view,
    files.length === 1 && to > from && node?.type.name === "image-block"
      ? { kind: "image", from, to, src: String(node.attrs.src) }
      : { kind: "images", from, to },
  );
  const transport = transfer ? ctx.get(mediaTransportCtx) : undefined;
  if (transfer && transport) {
    const transfers = [transfer, ...files.slice(1).map(() => beginMediaTransfer(view, { kind: "images", from, to })!)];
    view.dispatch(
      closeHistory(view.state.tr)
        .setMeta(clipboardImagePasteKey, { add: { id, from, to, transfers } })
        .setMeta("addToHistory", false),
    );
    transport.start?.();
    const upload = transport.capture?.() ?? transport.upload;
    void Promise.all(transfers.map((operation, index) => operation.start([files[index]!], upload))).then(
      () => removePendingUpload(view, id),
      () => removePendingUpload(view, id),
    );
    return true;
  }
  view.dispatch(
    closeHistory(view.state.tr)
      .setMeta(clipboardImagePasteKey, { add: { id, from, to, transfer } })
      .setMeta("addToHistory", false),
  );

  const schema = ctx.get(schemaCtx);
  const { uploader } = ctx.get(uploadConfig.key);
  void uploader(fileListFrom(files), schema, ctx, from)
    .then((uploaded) => {
      if (view.isDestroyed) return;
      if (!view.editable) {
        removePendingUpload(view, id);
        return;
      }
      const pending = clipboardImagePasteKey.getState(view.state)?.pending.find((candidate) => candidate.id === id);
      if (!pending) return;

      const content = Fragment.from(uploaded);
      let transaction = closeHistory(view.state.tr).setMeta(clipboardImagePasteKey, { remove: { id } });
      if (content.size > 0) {
        transaction = transaction.replaceRange(pending.from, pending.to, new Slice(content, 0, 0));
      }
      view.dispatch(transaction);
    })
    .catch(() => removePendingUpload(view, id));

  return true;
}
