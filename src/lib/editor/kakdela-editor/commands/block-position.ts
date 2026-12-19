import type { Node } from "@milkdown/kit/prose/model";

/** The handle follows the nearest content owner. Transforms resolve its list
 * container separately. */
export function getBlockHandlePosition(doc: Node, position: number): number | null {
  if (position < 0 || position > doc.content.size) return null;
  const $pos = doc.resolve(position);
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    const node = $pos.node(depth);
    if (node.type.spec.tableRole || node.type.name === "table") return null;
  }
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    if ($pos.node(depth).type.name === "list_item") {
      return $pos.before(depth);
    }
  }
  for (const name of ["callout", "blockquote"]) {
    for (let depth = $pos.depth; depth > 0; depth -= 1) {
      if ($pos.node(depth).type.name === name) return $pos.before(depth);
    }
  }
  return $pos.depth > 0 ? $pos.before(1) : position;
}
