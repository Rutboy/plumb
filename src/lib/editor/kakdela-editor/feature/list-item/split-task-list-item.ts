import type { NodeType } from "@milkdown/kit/prose/model";
import { NodeSelection, type Command } from "@milkdown/kit/prose/state";
import { canSplit } from "@milkdown/kit/prose/transform";

/**
 * Split a task item without copying its completion state to the new item.
 *
 * This is the non-empty branch of ProseMirror's splitListItem command with
 * explicit attributes for the item after the split. Empty items deliberately
 * fall through to Milkdown so its list-exit and nested-list lifting behavior
 * stays unchanged.
 */
export function splitTaskListItem(itemType: NodeType): Command {
  return (state, dispatch) => {
    const { selection } = state;
    const { $from, $to } = selection;
    const selectedNode = selection instanceof NodeSelection ? selection.node : null;

    if (
      (selectedNode?.isBlock ?? false)
      || $from.depth < 2
      || !$from.sameParent($to)
    ) return false;

    const currentItem = $from.node(-1);
    if (currentItem.type !== itemType || currentItem.attrs.checked == null) return false;

    // Let the standard command handle leaving a list through an empty item.
    if ($from.parent.content.size === 0) return false;

    const nextBlockType = $to.pos === $from.end()
      ? currentItem.contentMatchAt(0).defaultType
      : null;
    const newItemAttrs = {
      ...currentItem.attrs,
      checked: false,
      canceled: false,
      taskId: null,
      taskUnbound: false,
    };
    // At the start of the first paragraph, Enter inserts a blank item before
    // the original task. Keep identity and completion on the original content.
    const insertsBefore = selection.empty && $from.parentOffset === 0 && $from.index(-1) === 0;
    const nextItemAttrs = insertsBefore ? currentItem.attrs : newItemAttrs;
    const transaction = state.tr.delete($from.pos, $to.pos);
    const typesAfter = [
      { type: itemType, attrs: nextItemAttrs },
      nextBlockType ? { type: nextBlockType } : null,
    ];

    if (!canSplit(transaction.doc, $from.pos, 2, typesAfter)) return false;
    if (dispatch) {
      transaction.split($from.pos, 2, typesAfter);
      if (insertsBefore) transaction.setNodeMarkup($from.before($from.depth - 1), undefined, newItemAttrs);
      dispatch(transaction.scrollIntoView());
    }
    return true;
  };
}
