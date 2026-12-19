import { isHistoryTransaction } from "@milkdown/kit/prose/history";
import { Plugin, TextSelection, type EditorState } from "@milkdown/kit/prose/state";
import { $prose } from "@milkdown/kit/utils";

import { externalMarkdownPatchMeta } from "@/lib/editor/transaction-meta";

export type EmptyLinkInsertionController = {
  requestedAt: number | null;
  restoreFocusAt: number | null;
};

export function createEmptyLinkInsertionController(): EmptyLinkInsertionController {
  return { requestedAt: null, restoreFocusAt: null };
}

export function beginEmptyLinkInsertion(controller: EmptyLinkInsertionController, position: number): void {
  controller.requestedAt = position;
  controller.restoreFocusAt = null;
}

export function cancelEmptyLinkInsertion(controller: EmptyLinkInsertionController): void {
  controller.requestedAt = null;
  controller.restoreFocusAt = null;
}

function insertedLinkEnd(oldState: EditorState, newState: EditorState): number | null {
  const link = newState.schema.marks.link;
  const changedFrom = oldState.doc.content.findDiffStart(newState.doc.content);
  if (!link || changedFrom === null) return null;

  const diffEnd = oldState.doc.content.findDiffEnd(newState.doc.content);
  const changedTo = Math.max(changedFrom, diffEnd?.b ?? newState.doc.content.size);
  let result: number | null = null;
  newState.doc.nodesBetween(
    Math.max(0, changedFrom - 1),
    Math.min(newState.doc.content.size, changedTo + 1),
    (node, position) => {
      if (
        node.isText &&
        position < changedTo &&
        position + node.nodeSize > changedFrom &&
        node.marks.some((mark) => mark.type === link)
      )
        result = Math.max(result ?? 0, position + node.nodeSize);
    },
  );
  return result;
}

/**
 * Compatibility for the pinned Milkdown 7.22.1 link-tooltip component. Its
 * empty-selection URL flow refocuses the EditorView with a stale native
 * selection. KakDela Editor owns the bookmark and restores the mapped caret.
 */
export function createEmptyLinkInsertionSelectionPlugin(controller: EmptyLinkInsertionController) {
  return $prose(
    () =>
      new Plugin({
        appendTransaction(transactions, oldState, newState) {
          if (
            transactions.some(
              (transaction) => transaction.getMeta(externalMarkdownPatchMeta) || isHistoryTransaction(transaction),
            )
          ) {
            cancelEmptyLinkInsertion(controller);
            return null;
          }
          if (controller.requestedAt === null || !transactions.some((transaction) => transaction.docChanged))
            return null;

          const to = insertedLinkEnd(oldState, newState);
          if (to === null) return null;
          controller.requestedAt = null;
          controller.restoreFocusAt = to;
          return newState.tr.setSelection(TextSelection.create(newState.doc, to)).setStoredMarks([]);
        },
        props: {
          handleDOMEvents: {
            focus(view) {
              controller.requestedAt = null;
              const requestedPosition = controller.restoreFocusAt;
              if (requestedPosition === null) return false;
              controller.restoreFocusAt = null;

              queueMicrotask(() => {
                if (view.isDestroyed) return;
                const position = Math.max(0, Math.min(requestedPosition, view.state.doc.content.size));
                view.dispatch(
                  view.state.tr.setSelection(TextSelection.create(view.state.doc, position)).setStoredMarks([]),
                );
                view.focus();
              });
              return false;
            },
          },
        },
        view() {
          return {
            destroy() {
              cancelEmptyLinkInsertion(controller);
            },
          };
        },
      }),
  );
}
