import type { Ctx } from "@milkdown/kit/ctx";
import type { Node as ProseMirrorNode } from "@milkdown/kit/prose/model";
import type {
  EditorView,
  NodeView,
  ViewMutationRecord,
} from "@milkdown/kit/prose/view";

import { tableSchema } from "@milkdown/kit/preset/gfm";
import { $view } from "@milkdown/kit/utils";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";

import { tableBlockConfig } from "./config";
import { TableControls } from "./controls";

/**
 * Repository-owned table NodeView. React owns only the controls; ProseMirror
 * keeps permanent ownership of the tbody contentDOM and its caret lifecycle.
 */
export class KakDelaTableNodeView implements NodeView {
  readonly dom: HTMLElement;
  readonly contentDOM: HTMLTableSectionElement;
  readonly #root: Root;

  constructor(
    public ctx: Ctx,
    public node: ProseMirrorNode,
    public view: EditorView,
    public getPos: () => number | undefined,
  ) {
    this.dom = view.dom.ownerDocument.createElement("div");
    this.dom.className = "milkdown-table-block";
    this.dom.classList.toggle("readonly", !view.editable);
    this.contentDOM = view.dom.ownerDocument.createElement("tbody");
    this.contentDOM.dataset.contentDom = "true";
    this.contentDOM.className = "content-dom";
    this.#root = createRoot(this.dom);
    flushSync(() => {
      this.#root.render(
        <TableControls
          view={view}
          ctx={ctx}
          getPos={getPos}
          config={ctx.get(tableBlockConfig.key)}
          contentDOM={this.contentDOM}
          initialNode={node}
        />,
      );
    });
  }

  update(node: ProseMirrorNode) {
    if (node.type !== this.node.type) return false;
    // Selection-only updates keep contentDOM and the native focus target alive.
    if (node.eq(this.node) && this.view.editable === !this.dom.classList.contains("readonly")) return true;
    this.node = node;
    this.dom.classList.toggle("readonly", !this.view.editable);
    return true;
  }

  stopEvent(event: Event) {
    if (event.type === "drop" || event.type.startsWith("drag")) return true;
    const eventDocument = event.target instanceof Node
      ? event.target.ownerDocument
      : this.view?.dom.ownerDocument;
    const ownerWindow = eventDocument?.defaultView ?? window;
    if (
      (event.type === "mousedown" || event.type === "pointerdown")
      && event.target instanceof ownerWindow.Node
      && this.contentDOM.contains(event.target)
    ) return false;
    if (
      event.target instanceof ownerWindow.Element
      && event.target.closest("button, .cell-handle, .line-handle")
    ) return true;
    return false;
  }

  ignoreMutation(mutation: ViewMutationRecord) {
    if ((mutation.type as unknown) === "selection") return false;
    if (this.contentDOM === mutation.target && mutation.type === "attributes") return true;
    return !this.contentDOM.contains(mutation.target);
  }

  destroy() {
    this.#root.unmount();
    this.dom.remove();
    this.contentDOM.remove();
  }
}

export const kakDelaTableView = $view(
  tableSchema.node,
  (ctx) => (
    (node, view, getPos) => new KakDelaTableNodeView(ctx, node, view, getPos)
  ),
);
