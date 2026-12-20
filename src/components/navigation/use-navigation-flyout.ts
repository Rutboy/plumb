"use client";

import { useCallback, useEffect, useRef, type RefObject } from "react";

// R9 timing and focus rules, shared by controller-backed and controlled shells.
export function useNavigationFlyout({
  pinned,
  mobile,
  open,
  panel,
  resetKey,
  onClose,
  onReturnFocus,
}: {
  pinned: boolean;
  mobile: boolean;
  open: boolean;
  panel: RefObject<HTMLElement | null>;
  resetKey: string;
  onClose(): void;
  onReturnFocus(): void;
}) {
  const openTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelTimers = useCallback(() => {
    if (openTimer.current) clearTimeout(openTimer.current);
    if (closeTimer.current) clearTimeout(closeTimer.current);
  }, []);
  useEffect(() => cancelTimers, [cancelTimers]);
  useEffect(() => {
    cancelTimers();
  }, [cancelTimers, pinned, resetKey, mobile]);
  const scheduleOpen = (callback: () => void) => {
    if (pinned || !window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;
    cancelTimers();
    openTimer.current = setTimeout(callback, 140);
  };
  const leave = () => {
    cancelTimers();
    if (pinned || !window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;
    closeTimer.current = setTimeout(() => {
      if (
        !panel.current?.contains(document.activeElement) &&
        !document.querySelector('[role="menu"], [role="dialog"], [role="alertdialog"]')
      )
        onClose();
    }, 240);
  };
  useEffect(() => {
    if (!open || pinned || mobile) return;
    const escape = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        document.querySelector('[role="menu"], [role="dialog"], [role="alertdialog"]')
      )
        return;
      cancelTimers();
      onClose();
      onReturnFocus();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [open, pinned, mobile, onClose, onReturnFocus, cancelTimers]);
  return { cancelTimers, scheduleOpen, leave };
}
