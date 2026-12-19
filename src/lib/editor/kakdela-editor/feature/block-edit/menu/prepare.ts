import type { Ctx } from "@milkdown/kit/ctx";
import { paragraphSchema } from "@milkdown/kit/preset/commonmark";
import { closeHistory } from "@milkdown/kit/prose/history";
import { TextSelection, type EditorState } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";

import { getBlockTransformContextAtPosition } from "../../../commands/block";

/** Only a standalone paragraph can safely be replaced by every menu command. */
export function getSlashMenuFilter(state: EditorState): string | null {
  const { selection } = state;
  if (!(selection instanceof TextSelection) || !selection.empty) return null;
  const { $head } = selection;
  if ($head.depth !== 1 || $head.parent.type.name !== "paragraph" || $head.parentOffset !== $head.parent.content.size)
    return null;
  const text = $head.parent.textContent;
  return text.startsWith("/") ? text.slice(1) : null;
}

/** Opening + captures a target without editing/autosaving the document. */
export function prepareBlockMenuTarget(ctx: Ctx, view: EditorView, position: number) {
  const logicalBlock = getInsertionBlock(ctx, view.state, position);
  if (!logicalBlock) return null;

  return logicalBlock.pos;
}

/** Insertion also follows media/structural blocks which cannot be transformed. */
function getInsertionBlock(ctx: Ctx, state: EditorState, position: number) {
  if (position < 0 || position > state.doc.content.size) return null;
  const logicalBlock = getBlockTransformContextAtPosition(ctx, state, position);
  if (logicalBlock) return logicalBlock;
  const node = state.doc.nodeAt(position);
  return node?.isBlock ? { node, pos: position } : null;
}

export interface BlockMenuInsertionTarget {
  readonly position: number;
  readonly reuseParagraph: boolean;
}

/** Resolve once from the clicked handle, shared by the preview and insertion. */
export function getBlockMenuInsertionTarget(
  ctx: Ctx,
  view: EditorView,
  position: number,
): BlockMenuInsertionTarget | null {
  const block = getInsertionBlock(ctx, view.state, position);
  if (!block) return null;
  const reuseParagraph = block.node.type === paragraphSchema.type(ctx) && block.node.content.size === 0;
  return { position: reuseParagraph ? block.pos : block.pos + block.node.nodeSize, reuseParagraph };
}

/** TopBar inserts after the last selected top-level owner, never into a range.
 * In particular, a nested list, table or quote must not be split or replaced.
 */
export function getSelectionBlockMenuInsertionTarget(state: EditorState): BlockMenuInsertionTarget {
  const { selection, doc } = state;
  if (
    !selection.empty &&
    selection instanceof TextSelection &&
    selection.$to.depth > 0 &&
    selection.$to.parentOffset === 0
  ) {
    const { $to } = selection;
    // Ending at the first text position of a quote/list/table has not selected
    // any of that container's content either. Later children keep their owner.
    let atStart = true;
    for (let depth = 1; depth < $to.depth; depth += 1) {
      if ($to.index(depth) !== 0) atStart = false;
    }
    if (atStart) return { position: $to.before(1), reuseParagraph: false };
  }
  const end = selection.empty ? selection.to : Math.max(0, selection.to - 1);
  const $end = doc.resolve(end);
  const position = $end.depth ? $end.before(1) : end;
  const node = doc.nodeAt(position);
  const reuseParagraph =
    selection.empty && $end.depth === 1 && node?.type.name === "paragraph" && node.content.size === 0;
  return {
    position: reuseParagraph ? position : position + (node?.nodeSize ?? 0),
    reuseParagraph,
  };
}

/** Create the insertion paragraph only after an available item is selected. */
export function insertBlockMenuParagraph(ctx: Ctx, view: EditorView, target: BlockMenuInsertionTarget) {
  if (target.reuseParagraph) {
    const selection = TextSelection.near(view.state.doc.resolve(target.position + 1), 1);
    view.dispatch(closeHistory(view.state.tr.setSelection(selection)));
    view.focus();
    return view.state.selection.from;
  }

  const insertionPosition = target.position;
  const paragraph = paragraphSchema.type(ctx).create();
  const transaction = view.state.tr.insert(insertionPosition, paragraph);
  transaction.setSelection(TextSelection.near(transaction.doc.resolve(insertionPosition + 1), 1));
  view.dispatch(closeHistory(transaction).scrollIntoView());
  view.focus();
  return view.state.selection.from;
}
