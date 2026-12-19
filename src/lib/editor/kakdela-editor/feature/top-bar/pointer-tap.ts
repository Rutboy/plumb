import { createTapTracker, TAP_MOVE_THRESHOLD } from "@/lib/ui/pointer-tap";

export const TOP_BAR_TAP_MOVE_THRESHOLD = TAP_MOVE_THRESHOLD;

type TapGestureOptions = {
  stopPropagation?: boolean;
};

type ActivePointer = {
  pointerId: number;
  tracker: ReturnType<typeof createTapTracker>;
  action: () => void;
  stopPropagation: boolean;
};

export type PointerTapGestureState = {
  activePointer: ActivePointer | null;
  suppressNextCompatibilityClick: boolean;
};

export function createPointerTapGestureState(): PointerTapGestureState {
  return {
    activePointer: null,
    suppressNextCompatibilityClick: false,
  };
}

/** A touch command may remove its portal on pointerup. Chrome can then retarget
 * the compatibility click to a link/control underneath it. The surviving top
 * bar owns that one click; a new pointer gesture immediately releases the guard. */
export function installPointerTapClickGuard(ownerDocument: Document, state: PointerTapGestureState) {
  const reset = () => {
    state.suppressNextCompatibilityClick = false;
  };
  const guard = (event: MouseEvent) => {
    if (event.detail === 0 || !state.suppressNextCompatibilityClick) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.type === "click") reset();
  };
  ownerDocument.addEventListener("pointerdown", reset, true);
  ownerDocument.addEventListener("mousedown", guard, true);
  ownerDocument.addEventListener("click", guard, true);
  return () => {
    ownerDocument.removeEventListener("pointerdown", reset, true);
    ownerDocument.removeEventListener("mousedown", guard, true);
    ownerDocument.removeEventListener("click", guard, true);
  };
}

/**
 * Defers touch/pen activation until pointerup so a native pan that starts on a
 * control cannot run that control's command. Mouse and keyboard activation
 * continue through click, while pointerdown still preserves the editor selection.
 */
export function createPointerTapGesture(
  action: () => void,
  options: TapGestureOptions = {},
  state = createPointerTapGestureState(),
) {
  const stopPropagation = (event: Event) => {
    if (options.stopPropagation) event.stopPropagation();
  };

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || event.isPrimary === false) return;

    // Prevent the button from taking focus from the editor. Native scrolling
    // is controlled by touch-action and remains unblocked because move
    // events are never cancelled or captured here.
    event.preventDefault();
    stopPropagation(event);

    if (event.pointerType === "mouse") {
      state.activePointer = null;
      state.suppressNextCompatibilityClick = false;
      return;
    }

    state.suppressNextCompatibilityClick = false;
    const tracker = createTapTracker();
    tracker.start(event);
    state.activePointer = {
      pointerId: event.pointerId,
      tracker,
      action,
      stopPropagation: options.stopPropagation === true,
    };
  };

  const onPointerMove = (event: PointerEvent) => {
    const activePointer = state.activePointer;
    if (!activePointer || activePointer.pointerId !== event.pointerId) return;

    activePointer.tracker.move(event);
  };

  const finishPointer = (event: PointerEvent, cancelled: boolean) => {
    const activePointer = state.activePointer;
    if (!activePointer || activePointer.pointerId !== event.pointerId) return;

    state.activePointer = null;
    state.suppressNextCompatibilityClick = true;
    if (activePointer.stopPropagation) event.stopPropagation();

    const tap = activePointer.tracker.finish(event);
    if (cancelled || !tap) return;

    event.preventDefault();
    activePointer.action();
  };

  const onPointerUp = (event: PointerEvent) => finishPointer(event, false);
  const onPointerCancel = (event: PointerEvent) => finishPointer(event, true);

  const onClick = (event: MouseEvent) => {
    event.preventDefault();
    stopPropagation(event);

    // Touch/pen activation already ran on pointerup. Suppress the next
    // compatibility click across the whole top bar: after a pan it can target
    // a different control that moved under the release point.
    if (event.detail !== 0 && state.suppressNextCompatibilityClick) {
      state.suppressNextCompatibilityClick = false;
      return;
    }

    state.suppressNextCompatibilityClick = false;
    action();
  };

  return {
    onClick,
    onPointerCancel,
    onPointerDown,
    onPointerMove,
    onPointerUp,
  };
}
