import { Plugin } from "@milkdown/kit/prose/state";
import { $prose } from "@milkdown/kit/utils";

/** Blog bodies reserve H1 for the article title, including Markdown shortcuts and paste. */
export const blogHeadingGuard = $prose(
  () =>
    new Plugin({
      appendTransaction(transactions, _oldState, state) {
        if (!transactions.some((transaction) => transaction.docChanged)) return null;
        const transaction = state.tr;
        state.doc.descendants((node, position) => {
          if (node.type.name === "heading" && node.attrs.level === 1) {
            transaction.setNodeMarkup(position, undefined, { ...node.attrs, level: 2 });
          }
        });
        return transaction.docChanged ? transaction : null;
      },
    }),
);
