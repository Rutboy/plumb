export const BLOCK_MOVE_DRAG_TYPE = "application/x-kakdela-block-move";

export function isBlockMoveDrag(event: DragEvent) {
  return event.dataTransfer?.types.includes(BLOCK_MOVE_DRAG_TYPE) ?? false;
}
