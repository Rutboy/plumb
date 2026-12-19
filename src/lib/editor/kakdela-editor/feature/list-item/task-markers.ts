import { InputRule } from "@milkdown/kit/prose/inputrules";
import { $inputRule } from "@milkdown/kit/utils";

/** Extend ordinary task typing with portable cancellation and uppercase GFM X. */
export const extraTaskMarkerInputRule = $inputRule(
  () =>
    new InputRule(/^\[([-X])\]\s$/, (state, match, start, end) => {
      const position = state.doc.resolve(start);
      for (let depth = position.depth; depth > 0; depth -= 1) {
        const item = position.node(depth);
        if (item.type.name !== "list_item") continue;
        if (item.attrs.checked != null || position.index(depth) !== 0) return null;
        const canceled = match[1] === "-";
        return state.tr.deleteRange(start, end).setNodeMarkup(position.before(depth), undefined, {
          ...item.attrs,
          checked: !canceled,
          canceled,
          taskId: null,
          taskUnbound: false,
        });
      }
      return null;
    }),
);
