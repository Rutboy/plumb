import type { Ctx } from "@milkdown/kit/ctx";
import { block, blockConfig } from "@milkdown/kit/plugin/block";
import { findParent } from "@milkdown/kit/prose";

import { createEditorBlockHandleView } from "./kakdela-handle";

/** KakDela's desktop controls are the native block PluginView for the fork. */
export function configureBlockHandle(ctx: Ctx) {
  ctx.set(blockConfig.key, {
    filterNodes: (position) =>
      !findParent(
        (node) =>
          Boolean(node.type.spec.tableRole) ||
          node.type.name === "table" ||
          node.type.name === "blockquote" ||
          node.type.name === "callout",
      )(position),
  });
  ctx.set(block.key, {
    view: (view) => createEditorBlockHandleView(ctx, view),
  });
}
