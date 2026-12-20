"use client";

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";

export const KANBAN_SPLIT_WIDTH_STORAGE_KEY = "kakdela:kanban-split-view-width";
const MIN_WIDTH = 340;
const MAX_WIDTH = 620;
const BOARD_MIN_WIDTH = 440;
const WIDTH_CHANGED_EVENT = "kanban-split-width-changed";

function readPreference() {
  try {
    const stored = window.localStorage.getItem(KANBAN_SPLIT_WIDTH_STORAGE_KEY);
    const width = stored === null ? NaN : Number(stored);
    return Number.isFinite(width) && width >= MIN_WIDTH && width <= MAX_WIDTH ? width : null;
  } catch {
    return null;
  }
}

function subscribe(changed: () => void) {
  window.addEventListener("storage", changed);
  window.addEventListener(WIDTH_CHANGED_EVENT, changed);
  return () => {
    window.removeEventListener("storage", changed);
    window.removeEventListener(WIDTH_CHANGED_EVENT, changed);
  };
}
const serverPreference = () => null;

export function useKanbanSplitWidth(containerRef: RefObject<HTMLElement | null>, open: boolean) {
  const storedWidth = useSyncExternalStore(subscribe, readPreference, serverPreference);
  const [unsavedPreference, setUnsavedPreference] = useState<{ width: number | null } | null>(null);
  const preferredWidth = unsavedPreference ? unsavedPreference.width : storedWidth;
  const [containerWidth, setContainerWidth] = useState<number | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!open || !container) return;
    const measure = () => {
      const width = container.getBoundingClientRect().width;
      if (width > 0) setContainerWidth(width);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, [containerRef, open]);

  const maximum =
    containerWidth === null ? MAX_WIDTH : Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, containerWidth - BOARD_MIN_WIDTH));
  const defaultWidth = containerWidth === null ? MAX_WIDTH : Math.round(containerWidth / 2);
  const clamp = (width: number) => Math.min(maximum, Math.max(MIN_WIDTH, width));
  const width = clamp(preferredWidth ?? defaultWidth);
  const liveWidth = useRef(width);
  useLayoutEffect(() => {
    liveWidth.current = width;
  }, [width]);

  function resize(requestedWidth: number) {
    const nextWidth = clamp(requestedWidth);
    liveWidth.current = nextWidth;
    try {
      window.localStorage.setItem(KANBAN_SPLIT_WIDTH_STORAGE_KEY, String(nextWidth));
      setUnsavedPreference(null);
      window.dispatchEvent(new Event(WIDTH_CHANGED_EVENT));
    } catch {
      setUnsavedPreference({ width: nextWidth });
    }
  }

  function resizeBy(delta: number) {
    // Several keyboard events may arrive before React renders the updated
    // external-store snapshot. Each step starts at the last accepted width.
    resize(clamp(liveWidth.current) + delta);
  }

  function reset() {
    liveWidth.current = clamp(defaultWidth);
    // Removing the override restores the dynamic default on every screen size.
    try {
      window.localStorage.removeItem(KANBAN_SPLIT_WIDTH_STORAGE_KEY);
      setUnsavedPreference(null);
      window.dispatchEvent(new Event(WIDTH_CHANGED_EVENT));
    } catch {
      setUnsavedPreference({ width: null });
    }
  }

  return { width, minimum: MIN_WIDTH, maximum, resize, resizeBy, reset };
}
