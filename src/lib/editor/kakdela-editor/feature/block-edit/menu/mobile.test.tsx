import { fireEvent } from "@testing-library/dom";
import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { MobileBlockMenu, mobileBlockMenuBounds } from "./mobile";

it.each([
  { width: 390, height: 480, offsetLeft: 0, offsetTop: 120 },
  { width: 844, height: 180, offsetLeft: 20, offsetTop: 40 },
  { width: 393, height: 851, offsetLeft: 0, offsetTop: 0 },
  { width: 200, height: 90, offsetLeft: 60, offsetTop: 90 },
  { width: 0, height: 0, offsetLeft: 0, offsetTop: 0 },
])("keeps the whole scroll panel inside the visual viewport: %j", (viewport) => {
  const bounds = mobileBlockMenuBounds(viewport);
  expect(bounds.left).toBeGreaterThanOrEqual(viewport.offsetLeft);
  expect(bounds.left + bounds.width).toBeLessThanOrEqual(viewport.offsetLeft + viewport.width);
  expect(bounds.top).toBeLessThanOrEqual(viewport.offsetTop + viewport.height);
  expect(bounds.top - bounds.maxHeight).toBeGreaterThanOrEqual(viewport.offsetTop);
  expect(bounds.maxHeight).toBeGreaterThanOrEqual(0);
});

it("does not autofocus, remount or reset scroll during keyboard/rotation updates", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const input = document.createElement("textarea");
  document.body.append(input);
  input.focus();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  let mounted = true;
  const host = createRef<HTMLDivElement>();
  const hide = vi.fn();
  const contentRef = (node: HTMLDivElement | null) => {
    host.current = node;
  };
  const props = { host, hide, contentRef, ownerDocument: document, invocation: "slash" as const };
  try {
    await act(async () =>
      root.render(
        <MobileBlockMenu {...props} viewport={{ width: 390, height: 500, offsetLeft: 0, offsetTop: 100 }}>
          Commands
        </MobileBlockMenu>,
      ),
    );
    const panel = host.current!;
    panel.scrollTop = 120;
    expect(document.activeElement).toBe(input);
    await act(async () =>
      root.render(
        <MobileBlockMenu {...props} viewport={{ width: 844, height: 180, offsetLeft: 12, offsetTop: 40 }}>
          Commands
        </MobileBlockMenu>,
      ),
    );
    expect(host.current).toBe(panel);
    expect(panel.scrollTop).toBe(120);
    expect(document.activeElement).toBe(input);
    expect(panel.style.top).toBe("212px");
    fireEvent.pointerDown(panel);
    expect(fireEvent.mouseDown(panel)).toBe(false);
    expect(hide).not.toHaveBeenCalled();
    fireEvent.pointerDown(input);
    expect(hide).toHaveBeenCalledOnce();
    fireEvent.popState(window);
    expect(hide).toHaveBeenCalledTimes(2);
    await act(async () => root.unmount());
    mounted = false;
    fireEvent.pointerDown(input);
    fireEvent.popState(window);
    expect(hide).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(input);
  } finally {
    if (mounted) await act(async () => root.unmount());
    container.remove();
    input.remove();
    vi.unstubAllGlobals();
  }
});
