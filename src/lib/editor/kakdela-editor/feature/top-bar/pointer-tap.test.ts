import { describe, expect, it, vi } from "vitest";

import {
  createPointerTapGesture,
  createPointerTapGestureState,
  installPointerTapClickGuard,
  TOP_BAR_TAP_MOVE_THRESHOLD,
} from "./pointer-tap";

describe("compatibility click after a removed portal", () => {
  it("blocks the retargeted click on the control underneath without a timer", () => {
    const state = createPointerTapGestureState();
    const release = installPointerTapClickGuard(document, state);
    const underlay = document.createElement("a");
    const activate = vi.fn();
    underlay.addEventListener("click", activate);
    document.body.append(underlay);
    const gesture = createPointerTapGesture(() => {}, {}, state);
    gesture.onPointerDown(pointerEvent(underlay));
    gesture.onPointerUp(pointerEvent(underlay));
    const down = new MouseEvent("mousedown", { detail: 1, bubbles: true, cancelable: true });
    underlay.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    underlay.dispatchEvent(new MouseEvent("click", { detail: 1, bubbles: true, cancelable: true }));
    expect(activate).not.toHaveBeenCalled();
    expect(state.suppressNextCompatibilityClick).toBe(false);
    release();
    underlay.remove();
  });

  it("permits a fresh pointer gesture and keyboard activation", () => {
    const state = createPointerTapGestureState();
    const release = installPointerTapClickGuard(document, state);
    const button = document.createElement("button");
    document.body.append(button);
    const activate = vi.fn();
    button.addEventListener("click", activate);
    state.suppressNextCompatibilityClick = true;
    button.dispatchEvent(new MouseEvent("click", { detail: 0, bubbles: true, cancelable: true }));
    expect(activate).toHaveBeenCalledTimes(1);
    button.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    button.dispatchEvent(new MouseEvent("click", { detail: 1, bubbles: true, cancelable: true }));
    expect(activate).toHaveBeenCalledTimes(2);
    release();
    button.remove();
  });
});

function pointerEvent(target: EventTarget, overrides: Partial<PointerEvent> = {}) {
  return {
    button: 0,
    clientX: 20,
    clientY: 20,
    currentTarget: target,
    isPrimary: true,
    pointerId: 1,
    pointerType: "touch",
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    ...overrides,
  } as unknown as PointerEvent;
}

function clickEvent(target: EventTarget, overrides: Partial<MouseEvent> = {}) {
  return {
    currentTarget: target,
    detail: 1,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    ...overrides,
  } as unknown as MouseEvent;
}

describe("createPointerTapGesture", () => {
  it("rejects a displaced release even when the browser coalesces moves", () => {
    const action = vi.fn();
    const target = new EventTarget();
    const gesture = createPointerTapGesture(action);
    gesture.onPointerDown(pointerEvent(target));
    gesture.onPointerUp(pointerEvent(target, { clientX: 40 }));
    gesture.onClick(clickEvent(target));
    expect(action).not.toHaveBeenCalled();
  });
  it("runs a touch action on pointerup, never on pointerdown, and only once", () => {
    const action = vi.fn();
    const target = new EventTarget();
    const gesture = createPointerTapGesture(action);

    gesture.onPointerDown(pointerEvent(target));
    expect(action).not.toHaveBeenCalled();

    gesture.onPointerUp(pointerEvent(target));
    gesture.onClick(clickEvent(target));

    expect(action).toHaveBeenCalledTimes(1);
  });

  it("allows natural touch jitter below the movement threshold", () => {
    const action = vi.fn();
    const target = new EventTarget();
    const gesture = createPointerTapGesture(action);

    gesture.onPointerDown(pointerEvent(target));
    gesture.onPointerMove(
      pointerEvent(target, {
        clientX: 20 + TOP_BAR_TAP_MOVE_THRESHOLD - 1,
        clientY: 21,
      }),
    );
    gesture.onPointerUp(
      pointerEvent(target, {
        clientX: 20 + TOP_BAR_TAP_MOVE_THRESHOLD - 1,
        clientY: 21,
      }),
    );

    expect(action).toHaveBeenCalledTimes(1);
  });

  it("cancels an action after movement beyond the threshold and suppresses click", () => {
    const action = vi.fn();
    const target = new EventTarget();
    const gesture = createPointerTapGesture(action);

    gesture.onPointerDown(pointerEvent(target));
    gesture.onPointerMove(
      pointerEvent(target, {
        clientX: 20 + TOP_BAR_TAP_MOVE_THRESHOLD + 1,
      }),
    );
    gesture.onPointerUp(
      pointerEvent(target, {
        clientX: 20 + TOP_BAR_TAP_MOVE_THRESHOLD + 1,
      }),
    );
    gesture.onClick(clickEvent(target));

    expect(action).not.toHaveBeenCalled();
  });

  it("suppresses a post-swipe click even when another control moves under it", () => {
    const firstAction = vi.fn();
    const secondAction = vi.fn();
    const firstTarget = new EventTarget();
    const secondTarget = new EventTarget();
    const sharedState = createPointerTapGestureState();
    const firstGesture = createPointerTapGesture(firstAction, {}, sharedState);
    const secondGesture = createPointerTapGesture(secondAction, {}, sharedState);

    firstGesture.onPointerDown(pointerEvent(firstTarget));
    firstGesture.onPointerMove(
      pointerEvent(firstTarget, {
        clientX: 20 + TOP_BAR_TAP_MOVE_THRESHOLD + 1,
      }),
    );
    firstGesture.onPointerUp(
      pointerEvent(firstTarget, {
        clientX: 20 + TOP_BAR_TAP_MOVE_THRESHOLD + 1,
      }),
    );
    secondGesture.onClick(clickEvent(secondTarget));

    expect(firstAction).not.toHaveBeenCalled();
    expect(secondAction).not.toHaveBeenCalled();
  });

  it("cancels an action and suppresses click after pointercancel", () => {
    const action = vi.fn();
    const target = new EventTarget();
    const gesture = createPointerTapGesture(action);

    gesture.onPointerDown(pointerEvent(target));
    gesture.onPointerCancel(pointerEvent(target));
    gesture.onClick(clickEvent(target));

    expect(action).not.toHaveBeenCalled();
  });

  it("keeps mouse click and keyboard activation working", () => {
    const action = vi.fn();
    const target = new EventTarget();
    const gesture = createPointerTapGesture(action);

    gesture.onPointerDown(pointerEvent(target, { pointerType: "mouse" }));
    gesture.onPointerUp(pointerEvent(target, { pointerType: "mouse" }));
    gesture.onClick(clickEvent(target));
    gesture.onClick(clickEvent(target, { detail: 0 }));

    expect(action).toHaveBeenCalledTimes(2);
  });
});
