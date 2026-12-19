import { createTapTracker, TAP_MOVE_THRESHOLD } from "@/lib/ui/pointer-tap";

export const BLOCK_MENU_TAP_MOVE_THRESHOLD = TAP_MOVE_THRESHOLD;

type PointerTapState = {
  pointerId: number | null;
  suppressClick: boolean;
};

export function createBlockMenuTap(action: () => void) {
  const tracker = createTapTracker();
  const state: PointerTapState = {
    pointerId: null,
    suppressClick: false,
  };

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || event.isPrimary === false) return;
    if (event.pointerType === "mouse") {
      tracker.cancel();
      state.pointerId = null;
      state.suppressClick = false;
      return;
    }
    // WebKit needs the uncancelled pointerdown to emit the final click.
    // The menu keeps focus in the editor by cancelling mousedown instead.
    state.pointerId = event.pointerId;
    tracker.start(event);
    state.suppressClick = true;
  };

  const onPointerMove = (event: PointerEvent) => {
    if (state.pointerId !== event.pointerId) return;
    tracker.move(event);
  };

  const finish = (event: PointerEvent, cancelled: boolean) => {
    if (state.pointerId !== event.pointerId) return;
    state.pointerId = null;
    const tap = tracker.finish(event);
    // Keep the portal mounted through pointerup so the following native click
    // still targets this item, even when the editor scrolls after insertion.
    state.suppressClick = cancelled || !tap;
  };

  const onClick = (event: MouseEvent) => {
    event.preventDefault();
    if (event.detail !== 0 && state.suppressClick) {
      state.suppressClick = false;
      return false;
    }
    state.suppressClick = false;
    action();
    return true;
  };

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp: (event: PointerEvent) => finish(event, false),
    onPointerCancel: (event: PointerEvent) => finish(event, true),
    onClick,
  };
}
