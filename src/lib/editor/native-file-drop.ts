import { closeHistory, isHistoryTransaction } from "@milkdown/kit/prose/history";
import { Fragment, Slice, type Node } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import type { Attachment } from "@/model";
import { editorText } from "@/i18n";
import { formatNoteFileMarkdown } from "@/lib/note-files/markdown";
import { attachmentMarkdown, type NativeFileDrop } from "@/platform";
import { mapMediaPlacement } from "./kakdela-editor/media-placement";
import { hasMediaTransferInRange, type MediaPlacement } from "./kakdela-editor/media-transfer";
import { externalMarkdownPatchMeta } from "./transaction-meta";

type DropTargets = {
  image?: MediaPlacement;
  block?: MediaPlacement;
  widget?: { pos: number; node: Node };
};

const anchor = new PluginKey<DropTargets | null>("native-file-drop");

export const nativeDropTracking = $prose(
  () =>
    new Plugin<DropTargets | null>({
      key: anchor,
      props: {
        decorations(state) {
          const targets = anchor.getState(state);
          const pos = targets?.block?.from ?? targets?.image?.from;
          if (pos === undefined) return null;
          const status = Decoration.widget(
            pos,
            (view) => {
              const element = view.dom.ownerDocument.createElement("span");
              element.className = "image-upload-placeholder";
              element.setAttribute("role", "status");
              element.textContent = editorText("Сохранение файла…");
              return element;
            },
            { key: "native-file-drop-progress" },
          );
          return DecorationSet.create(state.doc, [status]);
        },
      },
      state: {
        init: () => null,
        apply(transaction, pending) {
          const requested = transaction.getMeta(anchor) as DropTargets | null | undefined;
          if (requested !== undefined) return requested;
          if (!pending || isHistoryTransaction(transaction) || transaction.getMeta(externalMarkdownPatchMeta))
            return null;
          const mapped = pending.widget && transaction.mapping.mapResult(pending.widget.pos, 1);
          const widget =
            mapped && !mapped.deleted && transaction.doc.nodeAt(mapped.pos) === pending.widget?.node
              ? { pos: mapped.pos, node: pending.widget.node }
              : undefined;
          if (pending.widget && !widget) return null;
          return {
            image: pending.image && mapMediaPlacement(pending.image, transaction),
            block: pending.block && mapMediaPlacement(pending.block, transaction),
            widget,
          };
        },
      },
    }),
);

export function captureNativeDrop(view: EditorView, { ticket, x, y }: NativeFileDrop, audioAvailable: boolean) {
  const target = view.dom.ownerDocument.elementFromPoint(x, y);
  if (!view.editable || view.composing || !target || !view.dom.contains(target)) return null;
  const hit = view.posAtCoords({ left: x, top: y });
  if (!hit) return null;
  const { doc } = view.state;
  const blockHit = doc.resolve(hit.inside >= 0 ? hit.inside : hit.pos);
  const blockNode = doc.nodeAt(blockHit.pos);
  const afterBlock = blockHit.depth
    ? blockHit.after(1)
    : blockHit.pos + (hit.inside >= 0 ? (blockNode?.nodeSize ?? 0) : 0);

  const widgetElement = target.closest(".editor-note-file-host, .kakdela-audio-node");
  const widgetPos = widgetElement ? view.posAtDOM(widgetElement, 0) : undefined;
  const widgetNode = widgetPos === undefined ? null : doc.nodeAt(widgetPos);
  const widget =
    widgetPos !== undefined &&
    widgetNode &&
    !widgetNode.attrs.src &&
    (widgetNode.type.name === "note-file" || widgetNode.type.name === "audio-block")
      ? { pos: widgetPos, node: widgetNode }
      : undefined;
  const audioOnly = widget?.node.type.name === "audio-block";
  if (
    widget &&
    ((!audioAvailable && audioOnly) || hasMediaTransferInRange(view, widget.pos, widget.pos + widget.node.nodeSize))
  )
    return null;

  return {
    image: { id: ticket, kind: "images", from: hit.pos, to: hit.pos },
    block: { id: ticket, kind: "file", from: afterBlock, to: afterBlock },
    widget,
    audioOnly,
  } satisfies DropTargets & { audioOnly: boolean };
}

export function trackNativeDrop(view: EditorView, targets: DropTargets | null) {
  if (!targets && !anchor.getState(view.state)) return;
  view.dispatch(view.state.tr.setMeta(anchor, targets).setMeta("addToHistory", false));
}

export function finishNativeDrop(
  view: EditorView,
  attachments: Attachment[],
  parse: (markdown: string) => Node | null | undefined,
  audioAvailable: boolean,
) {
  const targets = anchor.getState(view.state);
  if (!view.editable || !targets) return;
  const incoming = attachments.flatMap((item) => {
    const markdown =
      targets.widget?.node.type.name === "note-file" && attachments.length === 1 && item.kind !== "image"
        ? formatNoteFileMarkdown(item.id, item.name)
        : attachmentMarkdown(item);
    const node = parse(markdown)?.firstChild;
    return node ? [{ item, node }] : [];
  });
  const tr = closeHistory(view.state.tr);
  const widget = targets.widget;
  if (widget?.node.type.name === "audio-block" && (!audioAvailable || incoming[0]?.node.type !== widget.node.type))
    return;
  if (
    widget &&
    incoming.length === 1 &&
    (widget.node.type.name !== "audio-block" || audioAvailable) &&
    !hasMediaTransferInRange(view, widget.pos, widget.pos + widget.node.nodeSize)
  ) {
    const matched = incoming.findIndex(({ node }) => node.type === widget.node.type && node.attrs.src);
    if (matched >= 0) {
      const { node } = incoming.splice(matched, 1)[0]!;
      tr.setNodeMarkup(widget.pos, undefined, { ...widget.node.attrs, src: node.attrs.src, label: node.attrs.label });
    }
  }
  const afterBlock = targets.block && tr.doc.resolve(tr.mapping.map(targets.block.from, 1));
  const blockPos = afterBlock && (afterBlock.depth ? afterBlock.after(1) : afterBlock.pos);
  const imagePos = targets.image && tr.mapping.map(targets.image.from, -1);
  if (blockPos !== undefined && blockPos === imagePos && incoming.length) {
    tr.insert(blockPos, Fragment.fromArray(incoming.map(({ node }) => node)));
  } else {
    const blocks = incoming.filter(({ item }) => item.kind !== "image").map(({ node }) => node);
    const images = incoming.filter(({ item }) => item.kind === "image").map(({ node }) => node);
    if (blockPos !== undefined && blocks.length) tr.insert(blockPos, Fragment.fromArray(blocks));
    if (targets.image && images.length) {
      const pos = tr.mapping.map(targets.image.from, -1);
      tr.replaceRange(pos, pos, new Slice(Fragment.fromArray(images), 0, 0));
    }
  }
  if (!tr.docChanged) return;
  view.dispatch(tr.setMeta(anchor, null));
  view.dispatch(closeHistory(view.state.tr));
}
