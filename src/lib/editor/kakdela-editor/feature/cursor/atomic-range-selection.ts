import type { Node as ProseMirrorNode } from "@milkdown/kit/prose/model";
import { Selection, TextSelection } from "@milkdown/kit/prose/state";
import type { Mappable } from "@milkdown/kit/prose/transform";

// TextSelection requires both endpoints to be inside text. A selected block
// at the document edge has no text anchor on its outer side. Keep that exact
// boundary using ProseMirror's public Selection/bookmark extension contract.
export class AtomicRangeSelection extends Selection {
  eq(other: Selection) {
    return other instanceof AtomicRangeSelection && other.anchor === this.anchor && other.head === this.head;
  }
  map(doc: ProseMirrorNode, mapping: Mappable) {
    return atomicRangeSelection(doc, mapping.map(this.anchor), mapping.map(this.head));
  }
  getBookmark() {
    return new AtomicRangeBookmark(this.anchor, this.head);
  }
  toJSON() {
    return { type: "kakdela-atomic-range", anchor: this.anchor, head: this.head };
  }
  static fromJSON(doc: ProseMirrorNode, json: { anchor?: unknown; head?: unknown }) {
    if (typeof json.anchor !== "number" || typeof json.head !== "number")
      throw new RangeError("Invalid atomic range selection");
    return atomicRangeSelection(doc, json.anchor, json.head);
  }
}

class AtomicRangeBookmark {
  constructor(
    readonly anchor: number,
    readonly head: number,
  ) {}
  map(mapping: Mappable) {
    return new AtomicRangeBookmark(mapping.map(this.anchor), mapping.map(this.head));
  }
  resolve(doc: ProseMirrorNode) {
    return atomicRangeSelection(doc, this.anchor, this.head);
  }
}

export function atomicRangeSelection(doc: ProseMirrorNode, anchor: number, head: number): Selection {
  const $anchor = doc.resolve(anchor),
    $head = doc.resolve(head);
  if (anchor === head) return Selection.near($head);
  if ($anchor.parent.inlineContent && $head.parent.inlineContent) return new TextSelection($anchor, $head);
  return new AtomicRangeSelection($anchor, $head);
}

Selection.jsonID("kakdela-atomic-range", AtomicRangeSelection);
