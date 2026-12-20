import type { EditorView } from "@milkdown/kit/prose/view";

/** Opt-in, content-free diagnostics. Enable data-caret-debug on the editor DOM. */
export function traceCaret(view: EditorView, reason: string, detail: Record<string, unknown> = {}) {
  if (!view.dom.hasAttribute("data-caret-debug")) return;
  view.dom.dispatchEvent(
    new CustomEvent("kakdela:caret-debug", {
      bubbles: true,
      detail: {
        time: performance.now(),
        reason,
        position: view.state.selection.head,
        empty: view.state.selection.$head.parent.content.size === 0,
        composing: view.composing,
        ...detail,
      },
    }),
  );
}
