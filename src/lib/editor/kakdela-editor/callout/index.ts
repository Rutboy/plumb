import type { MilkdownPlugin } from "@milkdown/kit/ctx";
import { paragraphSchema } from "@milkdown/kit/preset/commonmark";
import type { ResolvedPos } from "@milkdown/kit/prose/model";
import { TextSelection, type Command } from "@milkdown/kit/prose/state";
import {
  $nodeSchema,
  $remark,
  $useKeymap,
} from "@milkdown/kit/utils";

import { normalizeCalloutType, remarkCallout } from "./remark-callout";

export { remarkCallout } from "./remark-callout";

export const remarkCalloutPlugin = $remark<"remarkCallout", undefined>(
  "remarkCallout",
  () => remarkCallout,
);

export const calloutSchema = $nodeSchema("callout", () => ({
  attrs: {
    calloutType: { default: "note", validate: "string" },
  },
  content: "block+",
  group: "block",
  defining: true,
  draggable: true,
  parseDOM: [{
    tag: "aside[data-kakdela-callout]",
    getAttrs: (dom) => ({
      calloutType: normalizeCalloutType(
        dom instanceof HTMLElement ? dom.dataset.kakdelaCallout : undefined,
      ),
    }),
  }],
  toDOM: (node) => {
    const calloutType = normalizeCalloutType(node.attrs.calloutType);
    return [
      "aside",
      {
        class: "kakdela-callout",
        "data-callout-type": calloutType,
        "data-kakdela-callout": calloutType,
      },
      0,
    ];
  },
  parseMarkdown: {
    match: (node) => node.type === "callout",
    runner: (state, node, type) => {
      state
        .openNode(type, { calloutType: normalizeCalloutType(node.calloutType) })
        .next(node.children)
        .closeNode();
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === "callout",
    runner: (state, node) => {
      state
        .openNode("callout", undefined, {
          calloutType: normalizeCalloutType(node.attrs.calloutType),
        })
        .next(node.content)
        .closeNode();
    },
  },
}));

function directCalloutDepth($position: ResolvedPos) {
  for (let depth = $position.depth - 1; depth > 0; depth -= 1) {
    if ($position.node(depth).type.name === "callout") return depth;
  }
  return -1;
}

function exitCalloutAtEnd(ctx: Parameters<typeof paragraphSchema.type>[0]): Command {
  return (state, dispatch) => {
    const { $cursor } = state.selection as TextSelection;
    if (
      !$cursor
      || $cursor.parent.type !== paragraphSchema.type(ctx)
      || $cursor.parent.content.size !== 0
      || $cursor.parentOffset !== 0
    ) return false;

    const depth = directCalloutDepth($cursor);
    if (depth < 0 || $cursor.depth !== depth + 1) return false;
    const callout = $cursor.node(depth);
    if ($cursor.index(depth) !== callout.childCount - 1) return false;

    const calloutPosition = $cursor.before(depth);
    if (dispatch) {
      const emptyParagraph = $cursor.parent;
      const removeEmptyTail = callout.childCount > 1;
      const emptyParagraphPosition = $cursor.before($cursor.depth);
      const insertionPosition = calloutPosition + callout.nodeSize
        - (removeEmptyTail ? emptyParagraph.nodeSize : 0);
      const transaction = state.tr;
      if (removeEmptyTail) {
        transaction.delete(
          emptyParagraphPosition,
          emptyParagraphPosition + emptyParagraph.nodeSize,
        );
      }
      transaction.insert(insertionPosition, paragraphSchema.type(ctx).create());
      transaction.setSelection(TextSelection.create(transaction.doc, insertionPosition + 1));
      dispatch(transaction.scrollIntoView());
    }
    return true;
  };
}

function unwrapEmptyCallout(ctx: Parameters<typeof paragraphSchema.type>[0]): Command {
  return (state, dispatch) => {
    const { $cursor } = state.selection as TextSelection;
    if (
      !$cursor
      || $cursor.parent.type !== paragraphSchema.type(ctx)
      || $cursor.parent.content.size !== 0
      || $cursor.parentOffset !== 0
    ) return false;

    const depth = directCalloutDepth($cursor);
    if (depth < 0 || $cursor.depth !== depth + 1) return false;
    const callout = $cursor.node(depth);
    if (callout.childCount !== 1) return false;

    const calloutPosition = $cursor.before(depth);
    if (dispatch) {
      const paragraph = paragraphSchema.type(ctx).create();
      const transaction = state.tr.replaceWith(
        calloutPosition,
        calloutPosition + callout.nodeSize,
        paragraph,
      );
      transaction.setSelection(TextSelection.create(transaction.doc, calloutPosition + 1));
      dispatch(transaction.scrollIntoView());
    }
    return true;
  };
}

export const calloutKeymap = $useKeymap("callout", {
  ExitCallout: {
    shortcuts: "Enter",
    priority: 100,
    command: (ctx) => exitCalloutAtEnd(ctx),
  },
  UnwrapEmptyCallout: {
    shortcuts: "Backspace",
    priority: 100,
    command: (ctx) => unwrapEmptyCallout(ctx),
  },
});

export const callout: MilkdownPlugin[] = [
  remarkCalloutPlugin,
  calloutSchema,
  calloutKeymap,
].flat();
