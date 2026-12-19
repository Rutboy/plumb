import type { Node } from "@milkdown/kit/prose/model";
import { ReplaceStep, type Mappable } from "@milkdown/kit/prose/transform";

/** History replays a structural copy without interpreting it as typed text. */
export class BlockDuplicateStep extends ReplaceStep {
  invert(doc: Node) {
    return BlockDuplicateStep.fromStep(super.invert(doc));
  }

  map(mapping: Mappable) {
    const step = super.map(mapping);
    return step && BlockDuplicateStep.fromStep(step);
  }

  merge() {
    return null;
  }

  private static fromStep(step: ReplaceStep) {
    return new BlockDuplicateStep(step.from, step.to, step.slice);
  }
}
