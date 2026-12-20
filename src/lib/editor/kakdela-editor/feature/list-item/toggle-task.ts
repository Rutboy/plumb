import { listItemSchema } from "@milkdown/kit/preset/commonmark";
import { closeHistory } from "@milkdown/kit/prose/history";
import { TextSelection } from "@milkdown/kit/prose/state";
import { $command } from "@milkdown/kit/utils";
import { listItemBlockConfig } from "./config";
import { editorTaskTarget } from "./tasks";

export const toggleCurrentTaskCommand = $command("ToggleCurrentTask", (ctx) => () => (state, dispatch) => {
  const { selection } = state;
  if (!(selection instanceof TextSelection)) return false;
  const { $head } = selection;
  for (let depth = $head.depth; depth > 0; depth -= 1) {
    const node = $head.node(depth);
    if (node.type !== listItemSchema.type(ctx)) continue;
    // An ordinary nested item must not toggle an ancestor task.
    if (
      typeof node.attrs.checked !== "boolean" ||
      selection.from < $head.start(depth) ||
      selection.to > $head.end(depth)
    )
      return false;
    const position = $head.before(depth);
    const checked = node.attrs.canceled ? false : !node.attrs.checked;
    const task = editorTaskTarget(state, position);
    if (
      dispatch &&
      checked &&
      task &&
      ctx.isInjected(listItemBlockConfig.key) &&
      ctx.get(listItemBlockConfig.key).tasks?.onBeforeComplete?.(task)
    )
      return true;
    dispatch?.(
      closeHistory(
        state.tr.setNodeAttribute(position, "checked", checked).setNodeAttribute(position, "canceled", false),
      ),
    );
    if (dispatch && task && ctx.isInjected(listItemBlockConfig.key)) {
      ctx.get(listItemBlockConfig.key).tasks?.onAction?.(checked ? "complete" : "reopen", {
        ...task,
        status: checked ? "DONE" : "OPEN",
      });
    }
    return true;
  }
  return false;
});
