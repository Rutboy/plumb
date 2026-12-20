import { TouchSensor } from "@dnd-kit/core";

/** Keep dnd-kit's touch lifecycle, including its delayed activation and click guard. */
export class KanbanTouchSensor extends TouchSensor {
  // Safari needs a non-passive listener installed before the gesture starts.
  // DraggableCard installs it on its own surface instead of TouchSensor's window.
  static setup() {
    return () => {};
  }

  constructor(props: ConstructorParameters<typeof TouchSensor>[0]) {
    const target = props.event.target;
    const owner = target instanceof Node ? target.ownerDocument : null;
    const view = owner?.defaultView;
    let activated = false;
    const cancel = () => target?.dispatchEvent(new Event("touchcancel", { bubbles: true }));
    const cancelPending = (event: Event) => {
      if (!activated && target instanceof Node && event.target instanceof Node && event.target.contains(target))
        cancel();
    };
    const cancelMultipleTouches = (event: TouchEvent) => {
      if (event.touches.length > 1) cancel();
    };
    const cleanup = () => {
      view?.removeEventListener("blur", cancel);
      view?.removeEventListener("pagehide", cancel);
      owner?.removeEventListener("scroll", cancelPending, true);
      owner?.removeEventListener("touchstart", cancelMultipleTouches, true);
    };
    super({
      ...props,
      onStart: (coordinates) => {
        activated = true;
        props.onStart(coordinates);
      },
      onAbort: (id) => {
        cleanup();
        props.onAbort(id);
      },
      onCancel: () => {
        cleanup();
        props.onCancel();
      },
      onEnd: () => {
        cleanup();
        props.onEnd();
      },
    });
    view?.addEventListener("blur", cancel);
    view?.addEventListener("pagehide", cancel);
    owner?.addEventListener("scroll", cancelPending, true);
    owner?.addEventListener("touchstart", cancelMultipleTouches, true);
  }
}

/** Pixels per second, with a continuous ramp inside the edge zone. */
export function kanbanEdgeVelocity(position: number, start: number, end: number, edge = 52, maxSpeed = 840) {
  if (end <= start) return 0;
  const zone = Math.min(edge, (end - start) / 2);
  if (position < start + zone) return -maxSpeed * Math.min(1, Math.max(0, (start + zone - position) / zone));
  if (position > end - zone) return maxSpeed * Math.min(1, Math.max(0, (position - end + zone) / zone));
  return 0;
}
