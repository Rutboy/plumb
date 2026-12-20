import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useNavigationFlyout } from "./use-navigation-flyout";
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it("retains R9 hover timing, pointer transit and Escape focus return", () => {
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const close = vi.fn(),
    focus = vi.fn(),
    opened = vi.fn();
  const { result } = renderHook(() =>
    useNavigationFlyout({
      pinned: false,
      mobile: false,
      open: true,
      panel: { current: null },
      resetKey: "meetings",
      onClose: close,
      onReturnFocus: focus,
    }),
  );
  act(() => {
    result.current.scheduleOpen(opened);
    vi.advanceTimersByTime(139);
  });
  expect(opened).not.toHaveBeenCalled();
  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(opened).toHaveBeenCalledOnce();
  act(() => {
    result.current.leave();
    vi.advanceTimersByTime(239);
    result.current.cancelTimers();
    vi.advanceTimersByTime(1);
  });
  expect(close).not.toHaveBeenCalled();
  act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
  expect(close).toHaveBeenCalledOnce();
  expect(focus).toHaveBeenCalledOnce();
});
