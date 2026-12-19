/** Shared gesture recognition only; callers own focus, events and activation. */
export const TAP_MOVE_THRESHOLD = 8;

type Pointer = Pick<PointerEvent, "pointerId" | "clientX" | "clientY">;

export function createTapTracker() {
  let active: { id: number; x: number; y: number; moved: boolean } | null = null;

  const move = (event: Pointer) => {
    if (!active || active.id !== event.pointerId) return;
    if ((event.clientX - active.x) ** 2 + (event.clientY - active.y) ** 2 > TAP_MOVE_THRESHOLD ** 2) {
      active.moved = true;
    }
  };

  return {
    start(event: Pointer) {
      active = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
    },
    move,
    finish(event: Pointer) {
      if (!active || active.id !== event.pointerId) return false;
      // Check release coordinates too: a browser may coalesce intermediate moves.
      move(event);
      const tap = !active.moved;
      active = null;
      return tap;
    },
    cancel() {
      active = null;
    },
  };
}
