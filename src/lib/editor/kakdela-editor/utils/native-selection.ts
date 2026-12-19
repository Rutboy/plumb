import { TextSelection } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";

/** Read a text caret/range without relying on the later selectionchange task. */
export function readNativeTextSelection(view: EditorView): TextSelection | null {
  if (!view.hasFocus() || view.composing || !(view.state.selection instanceof TextSelection)) return null;
  const selection = view.dom.ownerDocument.getSelection();
  if (
    !selection?.anchorNode ||
    !selection.focusNode ||
    !view.dom.contains(selection.anchorNode) ||
    !view.dom.contains(selection.focusNode)
  )
    return null;
  const anchor = view.posAtDOM(selection.anchorNode, selection.anchorOffset);
  const head = view.posAtDOM(selection.focusNode, selection.focusOffset);
  const $anchor = view.state.doc.resolve(anchor);
  const $head = view.state.doc.resolve(head);
  // Native controls and atom/container selections keep their own semantics.
  if (!$anchor.parent.inlineContent || !$head.parent.inlineContent) return null;
  return TextSelection.create(view.state.doc, anchor, head);
}

export function syncNativeTextSelection(view: EditorView, scroll = false): boolean {
  const selection = readNativeTextSelection(view);
  if (!selection) return false;
  if (!selection.eq(view.state.selection)) {
    const transaction = view.state.tr.setSelection(selection);
    view.dispatch(scroll ? transaction.scrollIntoView() : transaction);
  }
  return true;
}

export function isCaretNavigationKey(key: string): boolean {
  return /^(Arrow(Up|Down|Left|Right)|Home|End|PageUp|PageDown)$/.test(key);
}
