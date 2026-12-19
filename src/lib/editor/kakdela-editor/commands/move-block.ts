import { closeHistory } from "@milkdown/kit/prose/history";
import { Slice } from "@milkdown/kit/prose/model";
import { NodeSelection, Selection, TextSelection, type EditorState, type Transaction } from "@milkdown/kit/prose/state";
import { CellSelection } from "@milkdown/kit/prose/tables";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $command } from "@milkdown/kit/utils";

import { hasAudioDraftInRange } from "../feature/audio";
import { hasClipboardImageInRange } from "../feature/image-block/clipboard-paste";
import { hasImageOperationInRange } from "../feature/image-block/operations";
import { hasMediaTransferInRange } from "../media-transfer";
import { BlockMoveStep } from "./block-move-step";
import { getBlockTarget, type BlockTarget } from "./block-target";

export type MoveDirection = "up" | "down";
export type BlockDestination = MoveDirection | number;

/** Leave the editor's empty insertion line at EOF. Moving it into the
 * document would serialize an authored blank line. */
export function lastMoveIndex(target: BlockTarget) {
  const {
    $from: { parent, depth },
  } = target;
  let index = parent.childCount;
  if (depth === 0)
    while (index > 0) {
      const node = parent.child(index - 1);
      if (node.type.name !== "paragraph" || node.content.size) break;
      index -= 1;
    }
  return index;
}

function intersectsPendingMedia(view: EditorView, from: number, to: number) {
  return (
    hasMediaTransferInRange(view, from, to) ||
    hasClipboardImageInRange(view, from, to) ||
    hasImageOperationInRange(view, from, to) ||
    hasAudioDraftInRange(view, from, to)
  );
}

export function canMoveBlockTarget(view: EditorView, target: BlockTarget) {
  return (
    view.editable &&
    !view.composing &&
    target.$from.doc === view.state.doc &&
    target.endIndex <= lastMoveIndex(target) &&
    !intersectsPendingMedia(view, target.from, target.to)
  );
}

export function getBlockMove(
  state: EditorState,
  target: BlockTarget,
  destination: BlockDestination,
  view?: EditorView,
) {
  if ((view && (!view.editable || view.composing)) || state.doc !== target.$from.doc) return null;
  const { $from, from, to, startIndex, endIndex } = target;
  const { parent } = $from;
  const limit = lastMoveIndex(target);
  if (endIndex > limit) return null;

  let index: number;
  let position: number;
  if (destination === "up" || destination === "down") {
    const neighbor = parent.maybeChild(destination === "up" ? startIndex - 1 : endIndex);
    if (!neighbor) return null;
    index = destination === "up" ? startIndex - 1 : endIndex + 1;
    position = destination === "up" ? from - neighbor.nodeSize : to + neighbor.nodeSize;
  } else {
    if (!Number.isInteger(destination) || destination < 0 || destination > state.doc.content.size) return null;
    const boundary = state.doc.resolve(destination);
    if (!boundary.sameParent($from) || boundary.textOffset) return null;
    index = boundary.index();
    position = destination;
  }
  if (index > limit || (index >= startIndex && index <= endIndex)) return null;

  const up = index < startIndex;
  const lower = up ? position : from;
  const upper = up ? to : position;
  if (view && intersectsPendingMedia(view, lower, upper)) return null;

  const size = to - from;
  const offset = $from.start();
  const content = parent.content.cut(from - offset, to - offset);
  const gap = up
    ? parent.content.cut(position - offset, from - offset)
    : parent.content.cut(to - offset, position - offset);
  const firstIndex = Math.min(index, startIndex);
  const lastIndex = Math.max(index, endIndex);
  if (!parent.canReplace(firstIndex, lastIndex, up ? content.append(gap) : gap.append(content))) return null;

  return {
    firstIndex,
    lastIndex,
    lower,
    upper,
    from: up ? position : position - size,
    index: up ? index : index - (endIndex - startIndex),
    step: new BlockMoveStep(
      lower,
      upper,
      up ? position : to,
      up ? from : position,
      new Slice(content, 0, 0),
      up ? size : 0,
    ),
  };
}

function movedSelection(tr: Transaction, target: BlockTarget, position: number, selection: Selection) {
  const { doc } = tr;
  const delta = position - target.from;
  const end = target.to + delta;
  if (selection.from >= target.from && selection.from < target.to && selection.to <= target.to) {
    if (selection instanceof NodeSelection) return NodeSelection.create(doc, selection.from + delta);
    if (selection instanceof CellSelection) {
      return CellSelection.create(doc, selection.$anchorCell.pos + delta, selection.$headCell.pos + delta);
    }
  }
  if (selection instanceof TextSelection && selection.from >= target.from && selection.from < target.to) {
    if (selection.to < target.to)
      return TextSelection.between(doc.resolve(selection.anchor + delta), doc.resolve(selection.head + delta));
    // A native endpoint just beyond the source belonged to the leading
    // boundary of the next sibling. Use its equivalent after a trailing atom.
    const $end = doc.resolve(end);
    const terminal = target.$from.parent.child(target.endIndex - 1);
    const next = terminal.isAtom ? Selection.findFrom($end, 1, true)?.$from : undefined;
    const lastText =
      next && next.pos === end + next.depth - $end.depth ? next.pos : Selection.findFrom($end, -1, true)?.from;
    if (lastText !== undefined && lastText >= position) {
      const start = selection.from + delta;
      const backwards = selection.anchor > selection.head;
      return TextSelection.create(doc, backwards ? lastText : start, backwards ? start : lastText);
    }
  }
  const node = doc.nodeAt(position);
  return node && NodeSelection.isSelectable(node)
    ? NodeSelection.create(doc, position)
    : Selection.near(doc.resolve(position));
}

export function moveBlock(
  state: EditorState,
  target: BlockTarget,
  destination: BlockDestination,
  dispatch?: (tr: Transaction, moved: BlockTarget) => void,
  view?: EditorView,
  selection = state.selection,
  marks = state.storedMarks,
) {
  const move = getBlockMove(state, target, destination, view);
  if (!move) return false;
  if (!dispatch) return true;
  const tr = closeHistory(state.tr);
  if (tr.maybeStep(move.step).failed || tr.doc.eq(state.doc)) return false;
  if (target.$from.parent.type.name === "ordered_list") {
    const parent = tr.doc.resolve(move.from).parent;
    let position = move.lower;
    for (let index = move.firstIndex; index < move.lastIndex; index += 1) {
      const item = parent.child(index);
      const label = `${Number(parent.attrs.order) + index}.`;
      if (item.attrs.label !== label) tr.setNodeAttribute(position, "label", label);
      position += item.nodeSize;
    }
  }
  const movedEnd = move.from + (target.to - target.from);
  const last = target.$from.parent.child(target.endIndex - 1);
  const paragraph = state.schema.nodes.paragraph;
  if (
    selection instanceof TextSelection &&
    selection.to >= target.to &&
    selection.from < target.to &&
    movedEnd === tr.doc.content.size &&
    last.isAtom &&
    paragraph &&
    tr.doc.canReplaceWith(tr.doc.childCount, tr.doc.childCount, paragraph)
  ) {
    // Include the usual EOF insertion line in this history event so a
    // native range can still end just after its final atom.
    tr.insert(movedEnd, paragraph.create());
  }
  tr.setSelection(movedSelection(tr, target, move.from, selection));
  if (marks && tr.selection.empty && tr.selection.$head.parent.inlineContent) tr.setStoredMarks(marks);

  // NodeViews may be reused at another position. Keep the table's own
  // horizontal scroll with its node, including any table crossed by the move.
  const tableScrolls: { pos: number; left: number }[] = [];
  if (view)
    state.doc.nodesBetween(move.lower, move.upper, (node, pos) => {
      if (node.type.name !== "table") return;
      const wrapper = (view.nodeDOM(pos) as HTMLElement | null)?.querySelector?.(".table-wrapper");
      if (wrapper?.scrollLeft) {
        const moved = pos >= target.from && pos < target.to;
        const mapped = moved ? pos + move.from - target.from : tr.mapping.map(pos, 1);
        tableScrolls.push({ pos: mapped, left: wrapper.scrollLeft });
      }
      return false;
    });

  dispatch(tr.scrollIntoView(), {
    $from: tr.doc.resolve(move.from),
    from: move.from,
    to: movedEnd,
    startIndex: move.index,
    endIndex: move.index + target.endIndex - target.startIndex,
  });
  if (view) {
    if (view.state.doc === state.doc) return false;
    // Close the other edge of the history event as well. This transaction
    // changes only history grouping, even when the next input is immediate.
    view.dispatch(closeHistory(view.state.tr).setMeta("addToHistory", false));
    for (const { pos, left } of tableScrolls) {
      const wrapper = (view.nodeDOM(pos) as HTMLElement | null)?.querySelector?.(".table-wrapper");
      if (wrapper) wrapper.scrollLeft = left;
    }
  }
  return true;
}

export const moveCurrentBlockCommand = $command<MoveDirection, "MoveCurrentBlock">(
  "MoveCurrentBlock",
  () => (direction) => (state, dispatch, view) => {
    if (direction !== "up" && direction !== "down") return false;
    const target = getBlockTarget(state);
    return target ? moveBlock(state, target, direction, dispatch, view) : false;
  },
);
