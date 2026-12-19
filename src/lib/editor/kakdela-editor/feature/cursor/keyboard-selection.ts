import { NodeSelection, Plugin, Selection, TextSelection } from "@milkdown/kit/prose/state";
import { isCaretNavigationKey, readNativeTextSelection, syncNativeTextSelection } from "../../utils/native-selection";
import type { EditorView } from "@milkdown/kit/prose/view";
import { AtomicRangeSelection, atomicRangeSelection } from "./atomic-range-selection";

function extendAcrossAtoms(view: EditorView, event: KeyboardEvent) {
  if (
    !event.shiftKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    !/^Arrow(Left|Right|Up|Down)$/.test(event.key)
  )
    return false;
  const selection = view.state.selection;
  const direction = event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1;
  if (selection instanceof NodeSelection && selection.node.isBlock && selection.node.isAtom) {
    const next = Selection.findFrom(direction > 0 ? selection.$to : selection.$from, direction, true);
    if (!next) return false;
    view.focus();
    view.dispatch(
      view.state.tr
        .setSelection(atomicRangeSelection(view.state.doc, direction > 0 ? selection.from : selection.to, next.head))
        .scrollIntoView(),
    );
    return true;
  }
  if (!(selection instanceof TextSelection) && !(selection instanceof AtomicRangeSelection)) return false;
  const { $head } = selection;
  if (!$head.parent.isTextblock || $head.depth < 1) return false;
  const vertical = event.key === "ArrowUp" || event.key === "ArrowDown";
  if (
    vertical
      ? !view.endOfTextblock(direction < 0 ? "up" : "down")
      : $head.parentOffset !== (direction < 0 ? 0 : $head.parent.content.size)
  )
    return false;
  const boundary = direction > 0 ? $head.after() : $head.before();
  const next = Selection.findFrom(view.state.doc.resolve(boundary), direction, true);
  if (!(next instanceof TextSelection)) return false;
  let crossedAtom = false;
  let table = false;
  view.state.doc.nodesBetween(Math.min(boundary, next.head), Math.max(boundary, next.head), (node) => {
    if (node.type.spec.tableRole) table = true;
    if (node.isBlock && node.isAtom) {
      crossedAtom = true;
      return false;
    }
  });
  if (!crossedAtom || table) return false;
  view.dispatch(
    view.state.tr.setSelection(atomicRangeSelection(view.state.doc, selection.anchor, next.head)).scrollIntoView(),
  );
  return true;
}

export const nativeBoundarySelection = new Plugin({
  props: {
    createSelectionBetween(view, $anchor, $head) {
      if (view.state.selection instanceof AtomicRangeSelection && $anchor.pos === view.state.selection.anchor) {
        return atomicRangeSelection(view.state.doc, $anchor.pos, $head.pos);
      }
      return null;
    },
    handleKeyDown(view, event) {
      const imageFocused =
        view.state.selection instanceof NodeSelection &&
        view.dom.ownerDocument.activeElement?.tagName === "IMG" &&
        view.dom.contains(view.dom.ownerDocument.activeElement);
      if (!view.editable || (!view.hasFocus() && !imageFocused) || view.composing || event.isComposing) return false;
      if (extendAcrossAtoms(view, event)) return true;
      if (
        view.state.selection instanceof AtomicRangeSelection &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        /^(Arrow(Left|Right|Up|Down)|Home|End)$/.test(event.key)
      ) {
        const current = view.state.selection;
        const direction = /^(ArrowLeft|ArrowUp|Home)$/.test(event.key) ? "backward" : "forward";
        if (!event.shiftKey) {
          view.dispatch(
            view.state.tr
              .setSelection(
                Selection.near(
                  direction === "backward" ? current.$from : current.$to,
                  direction === "backward" ? -1 : 1,
                ),
              )
              .scrollIntoView(),
          );
          return true;
        }
        const native = view.dom.ownerDocument.getSelection();
        if (!native || typeof native.modify !== "function") return false;
        native.modify(
          "extend",
          direction,
          event.key === "Home" || event.key === "End"
            ? "lineboundary"
            : event.key === "ArrowUp" || event.key === "ArrowDown"
              ? "line"
              : "character",
        );
        if (!native.focusNode || !view.dom.contains(native.focusNode)) return false;
        const head = view.posAtDOM(native.focusNode, native.focusOffset);
        view.dispatch(
          view.state.tr.setSelection(atomicRangeSelection(view.state.doc, current.anchor, head)).scrollIntoView(),
        );
        return true;
      }
      if ((event.key !== "Home" && event.key !== "End") || event.altKey) return false;

      if (event.ctrlKey || event.metaKey) {
        if (event.shiftKey) return false;
        const selection = event.key === "Home" ? Selection.atStart(view.state.doc) : Selection.atEnd(view.state.doc);
        view.dispatch(view.state.tr.setSelection(selection).scrollIntoView());
        return true;
      }

      if (!(view.state.selection instanceof TextSelection) || !readNativeTextSelection(view)) return false;
      const selection = view.dom.ownerDocument.getSelection()!;
      if (typeof selection.modify !== "function") return false;
      // The browser owns visual line boundaries (wrapping, marks and bidi).
      // Commit its result in this keydown, before PM's delayed focus repair or
      // a decoration transaction can restore the pre-navigation selection.
      selection.modify(
        event.shiftKey ? "extend" : "move",
        event.key === "Home" ? "backward" : "forward",
        "lineboundary",
      );
      syncNativeTextSelection(view, true);
      return true;
    },
    handleDOMEvents: {
      keyup(view, event) {
        if (view.editable && !event.isComposing && isCaretNavigationKey(event.key)) {
          // Arrow navigation is native. Read it before an immediate grip/menu
          // action, rather than waiting for PM's selectionchange observer.
          syncNativeTextSelection(view);
        }
        return false;
      },
    },
  },
});
