"use client";

import { useLayoutEffect, useState, type RefObject } from "react";

export function useChatJumpFits(frame: RefObject<HTMLDivElement | null>, refreshKey?: string | null) {
  const [jumpFits, setJumpFits] = useState(false);

  useLayoutEffect(() => {
    const target = frame.current;
    if (!target) return;
    const measure = () => {
      const style = getComputedStyle(target);
      const controlHeight = parseFloat(style.getPropertyValue("--control-compact-height")) || 44;
      const bottomInset = parseFloat(style.getPropertyValue("--space-4")) || 16;
      setJumpFits(target.clientHeight >= controlHeight + bottomInset);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(target);
    return () => observer.disconnect();
  }, [frame, refreshKey]);

  return jumpFits;
}
