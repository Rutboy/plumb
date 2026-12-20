import { KANBAN_SPLIT_WIDTH_STORAGE_KEY, useKanbanSplitWidth } from "./use-kanban-split-width";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let containerWidth: number;
let measure: () => void;

beforeEach(() => {
  localStorage.clear();
  containerWidth = 1104;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        measure = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function setup() {
  const element = document.createElement("div");
  element.getBoundingClientRect = () => ({ width: containerWidth }) as DOMRect;
  const ref = { current: element };
  return renderHook(({ open }) => useKanbanSplitWidth(ref, open), { initialProps: { open: true } });
}

describe("kanban split width", () => {
  it.each([true, false])("retains every batched keyboard step with localStorage available: %s", (storageAvailable) => {
    if (!storageAvailable) {
      for (const method of ["getItem", "setItem", "removeItem"] as const) {
        vi.spyOn(Storage.prototype, method).mockImplementation(() => {
          throw new Error("unavailable");
        });
      }
    }
    const { result } = setup();
    act(() => result.current.resize(460));
    const step = result.current.resizeBy;
    act(() => {
      for (let index = 0; index < 7; index += 1) step(24);
    });
    expect(result.current.width).toBe(620);
    if (storageAvailable) expect(localStorage.getItem(KANBAN_SPLIT_WIDTH_STORAGE_KEY)).toBe("620");
    act(() => step(-24));
    expect(result.current.width).toBe(596);
  });

  it("uses half the container, bounded by panel and board limits, without saving a default", () => {
    const { result } = setup();
    expect(result.current.width).toBe(552);
    containerWidth = 1600;
    act(() => measure());
    expect(result.current.width).toBe(620);
    containerWidth = 900;
    act(() => measure());
    expect(result.current.width).toBe(450);
    containerWidth = 800;
    act(() => measure());
    expect(result.current.width).toBe(360); // The board keeps its 440px reserve.
    containerWidth = 700;
    act(() => measure());
    expect(result.current.width).toBe(340);
    expect(localStorage.getItem(KANBAN_SPLIT_WIDTH_STORAGE_KEY)).toBeNull();
  });

  it("preserves the preference through viewport clamp, reopen and remount", () => {
    const view = setup();
    act(() => view.result.current.resize(620));
    expect(localStorage.getItem(KANBAN_SPLIT_WIDTH_STORAGE_KEY)).toBe("620");
    containerWidth = 920;
    act(() => measure());
    expect(view.result.current.width).toBe(480);
    expect(localStorage.getItem(KANBAN_SPLIT_WIDTH_STORAGE_KEY)).toBe("620");
    view.rerender({ open: false });
    view.rerender({ open: true });
    expect(view.result.current.width).toBe(480);
    view.unmount();
    const next = setup();
    expect(next.result.current.width).toBe(480);
    containerWidth = 1104;
    act(() => measure());
    expect(next.result.current.width).toBe(620);
  });

  it.each(["", "not-a-width", "NaN", "Infinity", "339", "621", "-10"])("ignores invalid stored width %j", (stored) => {
    localStorage.setItem(KANBAN_SPLIT_WIDTH_STORAGE_KEY, stored);
    expect(setup().result.current.width).toBe(552);
  });

  it("resets to a responsive default and removes the override", () => {
    const { result } = setup();
    act(() => result.current.resize(400));
    act(() => result.current.reset());
    expect(result.current.width).toBe(552);
    expect(localStorage.getItem(KANBAN_SPLIT_WIDTH_STORAGE_KEY)).toBeNull();
    containerWidth = 1000;
    act(() => measure());
    expect(result.current.width).toBe(500);
  });

  it("keeps manual resizing and reset working when localStorage throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("unavailable");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("unavailable");
    });
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new Error("unavailable");
    });
    const { result } = setup();
    act(() => result.current.resize(400));
    expect(result.current.width).toBe(400);
    act(() => result.current.reset());
    expect(result.current.width).toBe(552);
  });
});
