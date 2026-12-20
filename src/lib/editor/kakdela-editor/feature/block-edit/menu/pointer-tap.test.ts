import { describe, expect, it, vi } from "vitest";

import { BLOCK_MENU_TAP_MOVE_THRESHOLD, createBlockMenuTap } from "./pointer-tap";

function pointer(overrides: Partial<PointerEvent> = {}) {
  return {
    button: 0,
    clientX: 20,
    clientY: 20,
    isPrimary: true,
    pointerId: 1,
    pointerType: "touch",
    preventDefault: vi.fn(),
    ...overrides,
  } as unknown as PointerEvent;
}

function click(overrides: Partial<MouseEvent> = {}) {
  return {
    detail: 1,
    preventDefault: vi.fn(),
    ...overrides,
  } as unknown as MouseEvent;
}

describe("createBlockMenuTap", () => {
  it("allows physical mouse input immediately after a cancelled touch", () => {
    const action = vi.fn();
    const gesture = createBlockMenuTap(action);
    gesture.onPointerDown(pointer());
    gesture.onPointerCancel(pointer());
    gesture.onPointerDown(pointer({ pointerType: "mouse" }));
    gesture.onClick(click());
    expect(action).toHaveBeenCalledOnce();
  });
  it("rejects a moved release without intermediate events and allows the next tap", () => {
    const action = vi.fn();
    const gesture = createBlockMenuTap(action);
    gesture.onPointerDown(pointer());
    gesture.onPointerUp(pointer({ clientX: 40 }));
    gesture.onClick(click());
    expect(action).not.toHaveBeenCalled();
    gesture.onPointerDown(pointer());
    gesture.onPointerUp(pointer({ clientX: 22 }));
    gesture.onClick(click());
    expect(action).toHaveBeenCalledOnce();
  });
  it.each(["touch", "pen"])("allows %s pointerdown to produce a native click", (pointerType) => {
    const down = pointer({ pointerType });
    const action = vi.fn();
    const gesture = createBlockMenuTap(action);
    gesture.onPointerDown(down);
    expect(down.preventDefault).not.toHaveBeenCalled();
    expect(action).not.toHaveBeenCalled();
    gesture.onPointerUp(pointer({ pointerType }));
    gesture.onClick(click());
    expect(action).toHaveBeenCalledOnce();
  });

  it("keeps the menu present through the touch release and activates once on click", () => {
    const action = vi.fn();
    const gesture = createBlockMenuTap(action);
    gesture.onPointerDown(pointer());
    gesture.onPointerUp(pointer());
    expect(action).not.toHaveBeenCalled();
    gesture.onClick(click());
    expect(action).toHaveBeenCalledTimes(1);
  });

  it("never runs an item after a scrolling gesture", () => {
    const action = vi.fn();
    const gesture = createBlockMenuTap(action);
    gesture.onPointerDown(pointer());
    const move = pointer({ clientY: 20 + BLOCK_MENU_TAP_MOVE_THRESHOLD + 1 });
    const up = pointer({ clientY: 20 + BLOCK_MENU_TAP_MOVE_THRESHOLD + 1 });
    gesture.onPointerMove(move);
    gesture.onPointerUp(up);
    gesture.onClick(click());
    expect(action).not.toHaveBeenCalled();
    expect(move.preventDefault).not.toHaveBeenCalled();
    expect(up.preventDefault).not.toHaveBeenCalled();
  });

  it("preserves native pan cancellation and subsequent keyboard activation", () => {
    const action = vi.fn();
    const gesture = createBlockMenuTap(action);
    const cancel = pointer();
    gesture.onPointerDown(pointer());
    gesture.onPointerCancel(cancel);
    gesture.onPointerUp(pointer());
    gesture.onClick(click());
    expect(cancel.preventDefault).not.toHaveBeenCalled();
    expect(action).not.toHaveBeenCalled();
    gesture.onClick(click({ detail: 0 }));
    expect(action).toHaveBeenCalledOnce();
  });

  it.each([{ pointerType: "mouse" }, { isPrimary: false }, { button: 2 }])(
    "does not cancel unrelated pointerdown input: %j",
    (overrides) => {
      const down = pointer(overrides);
      const gesture = createBlockMenuTap(vi.fn());
      gesture.onPointerDown(down);
      expect(down.preventDefault).not.toHaveBeenCalled();
    },
  );

  it("keeps mouse and keyboard clicks working", () => {
    const action = vi.fn();
    const gesture = createBlockMenuTap(action);
    gesture.onPointerDown(pointer({ pointerType: "mouse" }));
    gesture.onPointerUp(pointer({ pointerType: "mouse" }));
    gesture.onClick(click());
    gesture.onClick(click({ detail: 0 }));
    expect(action).toHaveBeenCalledTimes(2);
  });
});
