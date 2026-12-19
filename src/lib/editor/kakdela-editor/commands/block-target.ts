import type { Node, ResolvedPos } from "@milkdown/kit/prose/model";
import { NodeSelection, TextSelection, type EditorState } from "@milkdown/kit/prose/state";
import { CellSelection } from "@milkdown/kit/prose/tables";

import { getBlockHandlePosition } from "./block-position";

/** An interval of complete siblings in one immutable ProseMirror document. */
export type BlockTarget = {
  $from: ResolvedPos;
  from: number;
  to: number;
  startIndex: number;
  endIndex: number;
};

const isList = (node: Node) => node.type.name === "bullet_list" || node.type.name === "ordered_list";

export function getTableBlockPosition($pos: ResolvedPos): number | null {
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    if ($pos.node(depth).type.name === "table") return $pos.before(depth);
  }
  return null;
}

function singleBlock(doc: Node, position: number): BlockTarget | null {
  if (!Number.isInteger(position) || position < 0 || position >= doc.content.size) return null;
  const $from = doc.resolve(position);
  const startIndex = $from.index();
  const node = $from.parent.maybeChild(startIndex);
  if ($from.textOffset || !node?.isBlock || getTableBlockPosition($from) !== null) return null;
  return { $from, from: position, to: position + node.nodeSize, startIndex, endIndex: startIndex + 1 };
}

export function getBlockTargetRange(doc: Node, position: number, count: number): BlockTarget | null {
  const first = singleBlock(doc, position);
  if (!first || count < 1) return null;
  const last = count === 1 ? first : getBlockTargetAtIndex(first, first.startIndex + count - 1);
  return last && extendBlockTarget(first, last);
}

function caretBlock($pos: ResolvedPos, wholeTable = false) {
  const table = getTableBlockPosition($pos);
  if (table !== null) return wholeTable ? singleBlock($pos.doc, table) : null;
  const position = getBlockHandlePosition($pos.doc, $pos.pos);
  return position === null ? null : singleBlock($pos.doc, position);
}

/** Formatting keeps its native selection. A structural action opts into a table
 * explicitly, or supplies the exact node boundary owned by a desktop handle. */
export function getBlockTarget(
  { doc, selection }: EditorState,
  { handle, wholeTable = false }: { handle?: number; wholeTable?: boolean } = {},
): BlockTarget | null {
  const hovered = handle === undefined ? null : singleBlock(doc, handle);
  if (handle !== undefined && !hovered) return null;
  if (selection instanceof TextSelection && !selection.empty) {
    const range = selection.$from.blockRange(selection.$to, (node) => node === doc || isList(node));
    if (range) {
      const { $to } = selection;
      // The first caret in the following sibling is its leading boundary
      // for a text range, including first paragraphs inside list items.
      const atStart = $to.depth > range.depth && $to.pos === $to.before(range.depth + 1) + $to.depth - range.depth;
      const endIndex = range.endIndex - Number(atStart);
      const to = atStart ? $to.before(range.depth + 1) : range.end;
      const startOwner = caretBlock(selection.$from, wholeTable);
      const endOwner = caretBlock($to, wholeTable);
      if (
        endIndex > range.startIndex &&
        (!hovered || (hovered.from >= range.start && hovered.to <= to)) &&
        (endIndex - range.startIndex > 1 || atStart || startOwner?.from !== endOwner?.from)
      )
        return {
          $from: doc.resolve(range.start),
          from: range.start,
          to,
          startIndex: range.startIndex,
          endIndex,
        };
    }
  }
  if (hovered) return hovered;
  if (selection instanceof NodeSelection) return singleBlock(doc, selection.from);
  if (selection instanceof CellSelection) {
    const start = getTableBlockPosition(selection.$anchorCell);
    return wholeTable && start !== null && start === getTableBlockPosition(selection.$headCell)
      ? singleBlock(doc, start)
      : null;
  }
  return selection instanceof TextSelection ? caretBlock(selection.$head, wholeTable) : null;
}

export function getWholeListTarget(target: BlockTarget): BlockTarget | null {
  const { $from, startIndex, endIndex } = target;
  if (endIndex - startIndex !== 1 || !isList($from.parent) || $from.parent.child(startIndex).type.name !== "list_item")
    return null;
  return singleBlock($from.doc, $from.before());
}

export function extendBlockTarget(anchor: BlockTarget, end: BlockTarget): BlockTarget | null {
  if (anchor.$from.doc !== end.$from.doc || !anchor.$from.sameParent(end.$from)) return null;
  const first = anchor.from < end.from ? anchor : end;
  return {
    $from: first.$from,
    from: first.from,
    to: Math.max(anchor.to, end.to),
    startIndex: first.startIndex,
    endIndex: Math.max(anchor.endIndex, end.endIndex),
  };
}

export function getBlockTargetAtIndex(target: BlockTarget, index: number): BlockTarget | null {
  const { $from } = target;
  if (index < 0 || index >= $from.parent.childCount) return null;
  return singleBlock($from.doc, $from.posAtIndex(index));
}

/** Use the anchor's parent to resolve a hit inside a whole sibling wrapper. */
export function getBlockTargetAtHit(anchor: BlockTarget, position: number): BlockTarget | null {
  const { $from } = anchor;
  if (position < 0 || position > $from.doc.content.size) return null;
  const $hit = $from.doc.resolve(position);
  if ($hit.depth < $from.depth || $hit.start($from.depth) !== $from.start()) return null;
  const boundary = $hit.depth > $from.depth ? $hit.before($from.depth + 1) : position;
  return singleBlock($from.doc, boundary);
}

export function getBlockTargetRanges({ $from, from, startIndex, endIndex }: BlockTarget) {
  const ranges = [];
  for (let index = startIndex, pos = from; index < endIndex; index += 1) {
    const to = pos + $from.parent.child(index).nodeSize;
    ranges.push({ from: pos, to });
    pos = to;
  }
  return ranges;
}
