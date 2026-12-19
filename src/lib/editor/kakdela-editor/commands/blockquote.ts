import { chainCommands, joinBackward } from "@milkdown/kit/prose/commands";
import { undoInputRule } from "@milkdown/kit/prose/inputrules";
import { TextSelection } from "@milkdown/kit/prose/state";
import { $useKeymap } from "@milkdown/kit/utils";

// Milkdown's base Backspace uses joinTextblockBackward, which cannot lift a
// paragraph out of its quote. Native deletion is suppressed at block boundaries,
// so implement the structural edit as a transaction rather than browser DOM edits.
export const blockquoteKeymap = $useKeymap("blockquoteBoundary", {
  LiftFirstParagraph: {
    shortcuts: "Backspace",
    command: () => (state, dispatch, view) => {
      const selection = state.selection;
      if (!(selection instanceof TextSelection) || !selection.empty) return false;
      const { $from } = selection;
      if (
        $from.parent.type.name !== "paragraph" ||
        $from.parentOffset !== 0 ||
        $from.depth < 2 ||
        $from.node(-1).type.name !== "blockquote" ||
        $from.index(-1) !== 0
      )
        return false;
      return chainCommands(undoInputRule, joinBackward)(state, dispatch, view);
    },
  },
});
