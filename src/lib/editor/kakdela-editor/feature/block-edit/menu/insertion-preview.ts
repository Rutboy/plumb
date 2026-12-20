import { editorText } from "@/i18n";
import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import type { BlockMenuInsertionTarget } from "./prepare";

export const blockInsertionPreviewKey = new PluginKey<DecorationSet>("KAKDELA_BLOCK_INSERTION_PREVIEW");

export const blockInsertionPreview = $prose(
  () =>
    new Plugin({
      key: blockInsertionPreviewKey,
      state: {
        init: () => DecorationSet.empty,
        apply(transaction, previous) {
          const target = transaction.getMeta(blockInsertionPreviewKey) as BlockMenuInsertionTarget | null | undefined;
          // A changed document invalidates the captured position; never guess a new target.
          if (target === null || transaction.docChanged) return DecorationSet.empty;
          if (!target) return previous;
          const label = editorText("Новый блок");
          const decoration = target.reuseParagraph
            ? Decoration.node(target.position, target.position + transaction.doc.nodeAt(target.position)!.nodeSize, {
                class: "kakdela-block-insertion-preview",
                "data-insertion-placeholder": label,
              })
            : Decoration.widget(
                target.position,
                (view) => {
                  const line = view.dom.ownerDocument.createElement("div");
                  line.className = "kakdela-block-insertion-preview";
                  line.setAttribute("data-insertion-placeholder", label);
                  line.setAttribute("aria-hidden", "true");
                  return line;
                },
                { side: -1, ignoreSelection: true, stopEvent: () => true },
              );
          return DecorationSet.create(transaction.doc, [decoration]);
        },
      },
      props: { decorations: (state) => blockInsertionPreviewKey.getState(state) },
    }),
);
