import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";

export const blockTransformPreviewKey = new PluginKey<DecorationSet>("KAKDELA_BLOCK_TRANSFORM_PREVIEW");

export const blockTransformPreview = $prose(
  () =>
    new Plugin({
      key: blockTransformPreviewKey,
      state: {
        init: () => DecorationSet.empty,
        apply(transaction, previous) {
          const ranges = transaction.getMeta(blockTransformPreviewKey) as
            | { from: number; to: number }[]
            | null
            | undefined;
          if (ranges === null || transaction.docChanged) return DecorationSet.empty;
          if (ranges)
            return DecorationSet.create(
              transaction.doc,
              ranges.map((range) =>
                Decoration.node(range.from, range.to, { class: "kakdela-block-transform-preview" }),
              ),
            );
          return previous;
        },
      },
      props: { decorations: (state) => blockTransformPreviewKey.getState(state) },
    }),
);
