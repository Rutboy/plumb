import { editorText } from "@/i18n";
import { closeHistory } from "@milkdown/kit/prose/history";
import { Fragment, Slice, type Node } from "@milkdown/kit/prose/model";
import { NodeSelection, Selection, type Transaction } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";

import { parseManagedAudioHref } from "@/lib/audio/markdown";
import { parseNoteFileHref } from "@/lib/note-files/markdown";
import { copyBlockTaskIdentities, pendingTaskMoveIds } from "../feature/list-item/tasks";
import { BlockDuplicateStep } from "./block-duplicate-step";
import { getBlockTargetRange, type BlockTarget } from "./block-target";
import { canMoveBlockTarget } from "./move-block";

const structuralBlocks = new Set([
  "paragraph",
  "heading",
  "blockquote",
  "callout",
  "bullet_list",
  "ordered_list",
  "list_item",
  "table",
  "code_block",
  "hr",
  "note-file",
]);
const mediaNodes = new Set(["image", "image-block", "audio-block"]);

function containsMediaReference(node: Node) {
  return (
    mediaNodes.has(node.type.name) ||
    (node.type.name === "note-file" && !parseNoteFileHref(node.attrs.src)) ||
    node.marks.some((mark) => mark.type.name === "link" && Boolean(parseManagedAudioHref(mark.attrs.href)))
  );
}

export function getBlockDuplication(view: EditorView, target: BlockTarget) {
  const { from, to, startIndex, endIndex, $from } = target;
  if (
    view.isDestroyed ||
    !view.editable ||
    view.composing ||
    view.state.doc !== $from.doc ||
    endIndex !== startIndex + 1
  )
    return null;
  const boundary = getBlockTargetRange(view.state.doc, from, 1);
  if (!boundary || boundary.to !== to || boundary.startIndex !== startIndex || boundary.$from.pos !== $from.pos)
    return null;
  const { parent } = boundary.$from;
  const node = parent.child(startIndex);
  const pending = pendingTaskMoveIds(view);
  let containsMedia = containsMediaReference(node);
  let containsDefinition = node.type.name === "footnote_definition";
  let hasPendingTask = Boolean(pending?.has(node.attrs.taskId));
  if (!containsMedia && !containsDefinition && structuralBlocks.has(node.type.name)) {
    node.descendants((child) => {
      containsMedia ||= containsMediaReference(child);
      containsDefinition ||= child.type.name === "footnote_definition";
      hasPendingTask ||= Boolean(pending?.has(child.attrs.taskId));
      return !containsMedia && !containsDefinition;
    });
  }
  if (containsMedia)
    return {
      get disabled() {
        return editorText("Копирование медиа пока недоступно");
      },
    } as const;
  if (containsDefinition)
    return {
      get disabled() {
        return editorText("Определение сноски имеет уникальную метку");
      },
    } as const;
  if (!structuralBlocks.has(node.type.name)) return null;
  if (hasPendingTask)
    return {
      get disabled() {
        return editorText("Дождитесь завершения переноса задачи");
      },
    } as const;
  if (!canMoveBlockTarget(view, target) || !parent.canReplaceWith(endIndex, endIndex, node.type, node.marks)) {
    return {
      get disabled() {
        return editorText("Этот блок сейчас нельзя дублировать");
      },
    } as const;
  }
  return { node };
}

export function duplicateBlock(
  view: EditorView,
  target: BlockTarget,
  dispatch: (tr: Transaction, selected: BlockTarget) => void,
) {
  const duplication = getBlockDuplication(view, target);
  if (!duplication || !("node" in duplication) || !duplication.node) return false;
  const { state } = view;
  const { to, endIndex } = target;
  const copy = copyBlockTaskIdentities(duplication.node);
  const tr = closeHistory(state.tr);
  if (tr.maybeStep(new BlockDuplicateStep(to, to, new Slice(Fragment.from(copy), 0, 0))).failed) return false;

  const parent = tr.doc.resolve(to).parent;
  if (parent.type.name === "ordered_list") {
    let position = to;
    for (let index = endIndex; index < parent.childCount; index += 1) {
      const item = parent.child(index);
      const label = `${Number(parent.attrs.order) + index}.`;
      if (item.attrs.label !== label) tr.setNodeAttribute(position, "label", label);
      position += item.nodeSize;
    }
  }

  // Table editing owns native cell selection. The structural frame still
  // selects the whole copy, even when the underlying caret sits inside it.
  const selection =
    copy.type.name !== "table" && NodeSelection.isSelectable(copy)
      ? NodeSelection.create(tr.doc, to)
      : Selection.near(tr.doc.resolve(to + 1));
  const selected = getBlockTargetRange(tr.doc, to, 1);
  if (!selected) return false;
  dispatch(tr.setSelection(selection).scrollIntoView(), selected);
  if (view.state.doc === state.doc) return false;
  view.dispatch(closeHistory(view.state.tr).setMeta("addToHistory", false));
  return true;
}
