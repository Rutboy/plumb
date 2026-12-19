import { editorText } from "@/i18n";
import { Plugin } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";

/** Prompt slash discovery only on reusable empty top-level paragraphs. */
export const slashPlaceholderPlugin = $prose(
  () =>
    new Plugin({
      props: {
        decorations(state) {
          if (!state.selection.empty) return null;

          const { $anchor } = state.selection;
          const block = $anchor.parent;
          const noteIsEmpty = state.doc.childCount === 1 && !state.doc.firstChild?.content.size;
          const isEmptyTopLevelParagraph =
            $anchor.depth === 1 && block.type.name === "paragraph" && block.content.size === 0;
          if (noteIsEmpty || !isEmptyTopLevelParagraph) return null;

          const from = $anchor.before();
          return DecorationSet.create(state.doc, [
            Decoration.node(from, from + block.nodeSize, {
              class: "kakdela-slash-placeholder",
              "data-placeholder": editorText("Начните писать или введите /, чтобы открыть меню"),
            }),
          ]);
        },
      },
    }),
);
