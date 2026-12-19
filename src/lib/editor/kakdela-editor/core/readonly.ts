import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet } from "@milkdown/kit/prose/view";
import type { Node } from "@milkdown/kit/prose/model";
import { $prose } from "@milkdown/kit/utils";

type ReadonlyPresentation = { readonly: boolean; decorations: DecorationSet };
export const readonlyPresentationKey = new PluginKey<ReadonlyPresentation>("kakdela-readonly-presentation");

function presentation(doc: Node, readonly: boolean): ReadonlyPresentation {
  const decorations: Decoration[] = [];
  doc.descendants((node, position) => {
    if (!node.isText)
      decorations.push(
        Decoration.node(position, position + node.nodeSize, { "data-kakdela-readonly": String(readonly) }),
      );
  });
  return { readonly, decorations: DecorationSet.create(doc, decorations) };
}

/** setProps(editable) changes engine input but does not invalidate unchanged
 * NodeViews. Transient decorations update owned controls without changing the
 * document, task attributes, Markdown, selection, history or editor instance. */
export function readonlyPresentation(getReadonly: () => boolean) {
  return $prose(
    () =>
      new Plugin<ReadonlyPresentation>({
        key: readonlyPresentationKey,
        state: {
          init: (_, state) => presentation(state.doc, getReadonly()),
          apply(transaction, previous) {
            const readonly = transaction.getMeta(readonlyPresentationKey) as boolean | undefined;
            return transaction.docChanged || (readonly !== undefined && readonly !== previous.readonly)
              ? presentation(transaction.doc, readonly ?? previous.readonly)
              : previous;
          },
        },
        props: { decorations: (state) => readonlyPresentationKey.getState(state)?.decorations },
      }),
  );
}
