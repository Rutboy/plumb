import { closeHistory } from "@milkdown/kit/prose/history";
import { Plugin, PluginKey, NodeSelection } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { readonlyPresentationKey } from "../../core/readonly";
import { beginMediaTransfer, type MediaTransport } from "../../media-transfer";

type Target = { position: number; src: string };
type Operation = { add?: { id: number; target: Target }; remove?: number };
const key = new PluginKey<ReadonlyMap<number, Target>>("image-block-operations");
let sequence = 0;
const inlineUploads = new WeakMap<EditorView, Set<() => number | undefined>>();

export function hasImageOperationInRange(view: EditorView, from: number, to: number) {
  const contains = (pos: number | undefined) => pos !== undefined && pos >= from && pos < to;
  for (const target of key.getState(view.state)?.values() ?? []) if (contains(target.position)) return true;
  for (const getPos of inlineUploads.get(view) ?? []) if (contains(getPos())) return true;
  return false;
}

export async function uploadInlineImage(
  view: EditorView,
  getPos: () => number | undefined,
  upload: () => Promise<string>,
) {
  let pending = inlineUploads.get(view);
  if (!pending) inlineUploads.set(view, (pending = new Set()));
  const position = () => getPos();
  pending.add(position);
  try {
    return await upload();
  } finally {
    pending.delete(position);
  }
}

/** Runtime bookmarks never enter Markdown. Deleting/replacing a node invalidates its work. */
export const imageOperationsPlugin = $prose(
  () =>
    new Plugin({
      key,
      state: {
        init: () => new Map(),
        apply(tr, previous) {
          if (tr.getMeta(readonlyPresentationKey) === true) return new Map();
          const next = new Map<number, Target>();
          previous.forEach((target, id) => {
            const mapped = tr.mapping.mapResult(target.position, 1);
            const node = tr.doc.nodeAt(mapped.pos);
            if (!mapped.deleted && node?.type.name === "image-block" && node.attrs.src === target.src) {
              next.set(id, { ...target, position: mapped.pos });
            }
          });
          const operation = tr.getMeta(key) as Operation | undefined;
          if (operation?.add) next.set(operation.add.id, operation.add.target);
          if (operation?.remove !== undefined) next.delete(operation.remove);
          return next;
        },
      },
    }),
);

export function beginImageOperation(view: EditorView, position: number) {
  const node = view.state.doc.nodeAt(position);
  if (!view.editable || node?.type.name !== "image-block") return null;
  const id = ++sequence;
  let activeView: EditorView | undefined = view;
  const background = beginMediaTransfer(view, {
    kind: "image",
    from: position,
    to: position + node.nodeSize,
    src: String(node.attrs.src),
    localCommit: true,
  });
  background?.detachListeners.add(() => {
    activeView = undefined;
  });
  view.dispatch(
    view.state.tr
      .setMeta(key, { add: { id, target: { position, src: node.attrs.src } } })
      .setMeta("addToHistory", false),
  );
  const target = () =>
    activeView && !activeView.isDestroyed && activeView.editable ? key.getState(activeView.state)?.get(id) : undefined;
  const cancel = () => {
    background?.cancel();
    if (activeView && !activeView.isDestroyed && key.getState(activeView.state)?.has(id))
      activeView.dispatch(activeView.state.tr.setMeta(key, { remove: id }).setMeta("addToHistory", false));
  };
  return {
    background: Boolean(background),
    detached: () => background?.detached ?? false,
    upload: background
      ? async (file: File, transport: MediaTransport) => (await background.start([file], transport))[0] ?? ""
      : undefined,
    position: () => target()?.position,
    current: () => Boolean(target()),
    cancel,
    commit(src: string) {
      if (background?.detached) return true;
      const current = target();
      if (!current || !activeView) return false;
      const image = activeView.state.doc.nodeAt(current.position)!;
      // Read current attrs: caption, alt and display width may have changed during upload.
      const tr = closeHistory(activeView.state.tr).setNodeMarkup(current.position, undefined, {
        ...image.attrs,
        src,
        ratio: 1,
      });
      activeView.dispatch(tr.setMeta(key, { remove: id }).setSelection(NodeSelection.create(tr.doc, current.position)));
      return true;
    },
  };
}

export type ImageOperation = NonNullable<ReturnType<typeof beginImageOperation>>;
