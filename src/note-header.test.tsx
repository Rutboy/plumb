import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { NoteHeader } from "./note-header";

// KakDela components/note-header.test.tsx, desktop scroll container.
let mounted: { root: Root; host: HTMLElement } | undefined;

async function render(view: ReactNode) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  mounted = { root, host };
  const rerender = (next: ReactNode) => act(async () => root.render(next));
  await rerender(view);
  return { host, rerender };
}

afterEach(async () => {
  if (mounted) {
    const { root, host } = mounted;
    await act(async () => root.unmount());
    host.remove();
    mounted = undefined;
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("keeps scroll hysteresis while title editing temporarily expands the same header", async () => {
  vi.useFakeTimers();
  let markerBottom = 30;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return new DOMRect(0, this.classList.contains("note-header-marker") ? markerBottom : 0, 0, 0);
  });
  const change = vi.fn();
  const view = (expanded: boolean) => (
    <div data-editor-scroll-container="true" data-testid="scroller">
      <NoteHeader kind="journal" expanded={expanded} onCompactChange={change}>
        <h1>Название</h1>
      </NoteHeader>
    </div>
  );
  const { host, rerender } = await render(view(false));
  const header = host.querySelector("header")!;
  const scroller = host.querySelector('[data-testid="scroller"]')!;
  const scrollTo = async (bottom: number) => {
    markerBottom = bottom;
    scroller.dispatchEvent(new Event("scroll"));
    await act(() => vi.advanceTimersByTimeAsync(32));
  };
  await scrollTo(7);
  expect(header).toHaveAttribute("data-compact", "true");
  await scrollTo(12);
  expect(header).toHaveAttribute("data-compact", "true");
  await rerender(view(true));
  expect(header).toHaveAttribute("data-compact", "false");
  await scrollTo(-10);
  expect(header).toHaveAttribute("data-compact", "false");
  await rerender(view(false));
  expect(host.querySelector("header")).toBe(header);
  expect(header).toHaveAttribute("data-compact", "true");
  await scrollTo(25);
  expect(header).toHaveAttribute("data-compact", "false");
  expect(change.mock.calls.map(([compact]) => compact)).toEqual([false, true, false, true, false]);
});

it("does not report an unchanged state when the callback identity changes", async () => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 30, 0, 0));
  const change = vi.fn();
  const { rerender } = await render(
    <NoteHeader kind="journal" onCompactChange={change}>
      Название
    </NoteHeader>,
  );
  const replacement = vi.fn();
  await rerender(
    <NoteHeader kind="journal" onCompactChange={replacement}>
      Название
    </NoteHeader>,
  );
  expect(change).toHaveBeenCalledTimes(1);
  expect(replacement).not.toHaveBeenCalled();
});

it.each(["journal", "regular"] as const)(
  "%s commits a fast intentional scroll even when scrollend precedes RAF",
  async (kind) => {
    vi.useFakeTimers();
    let markerBottom = 30;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return new DOMRect(0, this.classList.contains("note-header-marker") ? markerBottom : 0, 0, 0);
    });
    const { host } = await render(
      <div data-editor-scroll-container data-testid="scroller">
        <NoteHeader kind={kind}>
          <h1>Название</h1>
        </NoteHeader>
      </div>,
    );
    const scroller = host.querySelector('[data-testid="scroller"]')!;
    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: 100 }));
    markerBottom = 7;
    scroller.dispatchEvent(new Event("scroll"));
    scroller.dispatchEvent(new Event("scrollend"));
    await act(() => vi.advanceTimersByTimeAsync(32));
    expect(host.querySelector("header")).toHaveAttribute("data-compact", "true");
  },
);

it.each(["journal", "regular"] as const)(
  "%s reserves measured expanded height and tracks the actual animated bottom",
  async (kind) => {
    vi.useFakeTimers();
    let height = 96;
    let marker = 30;
    let resized = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resized = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("note-header")
        ? new DOMRect(0, 20, 300, height)
        : new DOMRect(0, this.classList.contains("note-header-marker") ? marker : 0, 300, 0);
    });
    const { host } = await render(
      <div data-editor-scroll-container data-testid="scroller">
        <NoteHeader kind={kind}>
          <h1>Название</h1>
        </NoteHeader>
      </div>,
    );
    const scroller = host.querySelector<HTMLElement>('[data-testid="scroller"]')!;
    marker = 7;
    scroller.dispatchEvent(new Event("scroll"));
    await act(() => vi.advanceTimersByTimeAsync(32));
    height = 44;
    await act(async () => resized());
    const spacer = scroller.querySelector<HTMLElement>(".note-header-spacer")!;
    expect(spacer.style.height).toBe("52px");
    expect(scroller.style.getPropertyValue("--editor-sticky-top")).toBe("64px");
    height = 70;
    await act(async () => resized());
    expect(spacer.style.height).toBe("26px");
    expect(scroller.style.getPropertyValue("--editor-sticky-top")).toBe("90px");
  },
);
