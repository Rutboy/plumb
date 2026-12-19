import type { ActiveNode } from "@milkdown/kit/plugin/block";
import type { EditorView } from "@milkdown/kit/prose/view";

/** Keep the draggable block's horizontal edge, but anchor to its content start. */
export function firstLineAnchorRect(active: ActiveNode, view: EditorView, handleHeight: number): DOMRect {
  const block = active.el.getBoundingClientRect();
  let node = active.node;
  let position = active.$pos.pos;

  // Follow only the first content branch. In particular, an empty first
  // paragraph must not send the handle to a later paragraph or nested list.
  // Model nodes bypass list markers, callout icons and other node-view chrome.
  while (!node.isTextblock && !node.isAtom && node.firstChild) {
    position += 1;
    node = node.firstChild;
  }

  if (node.isTextblock) {
    // The public view API measures the rendered character/BR with DOM ranges,
    // including marks, wrapping, padding and empty textblocks. No selection
    // mutation or assumed font/line height is needed.
    const line = view.coordsAtPos(position + 1, 1);
    return new DOMRect(block.left, line.top, block.width, line.bottom - line.top);
  }

  // Images and other non-text leaves attach to their upper content band, never
  // their full-height centre. Match that band to the measured handle height so
  // Floating UI's centre alignment keeps a tall atom and its handle top-aligned.
  // Short leaves (for example an HR) retain their own height and stay centred.
  const content = view.nodeDOM(position);
  const contentRect = content instanceof Element ? content.getBoundingClientRect() : block;
  const height = Math.min(contentRect.height, Math.max(0, handleHeight));
  return new DOMRect(block.left, contentRect.top, block.width, height);
}
