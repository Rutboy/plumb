import { commandsCtx } from "@milkdown/kit/core";
import { linkSchema } from "@milkdown/kit/preset/commonmark";
import { TextSelection } from "@milkdown/kit/prose/state";
import { $useKeymap } from "@milkdown/kit/utils";

import {
  beginEmptyLinkInsertion,
  cancelEmptyLinkInsertion,
  type EmptyLinkInsertionController,
} from "./selection";
import { linkTooltipAPI, toggleLinkCommand } from "./state";

export function createLinkKeymap(controller: EmptyLinkInsertionController) {
  return $useKeymap("kakDelaLink", {
    OpenLink: {
      shortcuts: "Mod-k",
      command: (ctx) => (state, dispatch, view) => {
        if (!view?.editable || !(state.selection instanceof TextSelection)) return false;
        if (!dispatch) return true;

        const { selection } = state;
        const { $from } = selection;
        const link = linkSchema.type(ctx);
        const child = $from.parent.childAfter($from.parentOffset);
        const mark = link.isInSet(child.node?.marks ?? $from.marks());
        cancelEmptyLinkInsertion(controller);

        if (mark) {
          // A link can span several inline nodes (e.g. bold text inside it).
          // Pass its entire contiguous range to the existing edit popup.
          let from = $from.start() + child.offset;
          let to = from + (child.node?.nodeSize ?? 0);
          let index = child.index;
          while (index > 0 && mark.isInSet($from.parent.child(index - 1).marks)) {
            from -= $from.parent.child(--index).nodeSize;
          }
          index = child.index + (child.node ? 1 : 0);
          while (index < $from.parent.childCount && mark.isInSet($from.parent.child(index).marks)) {
            to += $from.parent.child(index++).nodeSize;
          }
          if (selection.to <= to) {
            ctx.get(linkTooltipAPI.key).editLink(mark, from, to);
            return true;
          }
        }

        if (selection.empty) beginEmptyLinkInsertion(controller, selection.from);
        // Same insertion UI and selection bookmark as the toolbar. Returning
        // true lets ProseMirror prevent the browser's default Mod-k action.
        return ctx.get(commandsCtx).call(toggleLinkCommand.key);
      },
    },
  });
}
