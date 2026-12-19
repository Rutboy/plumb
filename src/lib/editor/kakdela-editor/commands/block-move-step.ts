import type { Node } from "@milkdown/kit/prose/model";
import { ReplaceAroundStep, type Mappable } from "@milkdown/kit/prose/transform";

/** Reordering retains its identity in ProseMirror history, even after mapping
 * across edits or reversing direction. Its replacement remains a PM step. */
export class BlockMoveStep extends ReplaceAroundStep {
  get movedFrom() {
    return this.from + (this.insert === 0 ? this.gapTo - this.gapFrom : 0);
  }

  invert(doc: Node) {
    return BlockMoveStep.fromStep(super.invert(doc));
  }

  map(mapping: Mappable) {
    const step = super.map(mapping);
    return step && BlockMoveStep.fromStep(step);
  }

  private static fromStep(step: ReplaceAroundStep) {
    return new BlockMoveStep(step.from, step.to, step.gapFrom, step.gapTo, step.slice, step.insert);
  }
}
