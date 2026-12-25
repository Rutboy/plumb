"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { AttachmentGroup } from "@/components/ui/attachment";
import { createTapTracker, TAP_MOVE_THRESHOLD } from "@/lib/ui/pointer-tap";

// The strip owns gestures across all cards, including a click retargeted to a
// different card or its remove action after scrolling. Touch remains native.
export function ChatDocumentStrip({ children, label }: { children: ReactNode; label: string }) {
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const track = element.current;
    if (!track) return;
    const document = track.ownerDocument,
      view = document.defaultView!;
    const tap = createTapTracker();
    let pointer: {
      id: number;
      type: string;
      x: number;
      y: number;
      left: number;
      dragging: boolean;
      action: HTMLButtonElement | null;
    } | null = null;
    let suppressClick = false;
    const measure = () => {
      track.dataset.scrollable = String(track.scrollWidth > track.clientWidth);
    };
    const resize = new ResizeObserver(measure);
    resize.observe(track);
    const mutation = new MutationObserver(measure);
    mutation.observe(track, { childList: true });
    measure();
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey || track.scrollWidth <= track.clientWidth) return;
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? track.clientWidth : 1;
      const next = Math.max(0, Math.min(track.scrollWidth - track.clientWidth, track.scrollLeft + delta * scale));
      if (next === track.scrollLeft) return; // Release the page at either edge.
      event.preventDefault();
      track.scrollLeft = next;
    };
    const down = (event: PointerEvent) => {
      if (event.button !== 0 || event.isPrimary === false) return;
      suppressClick = false;
      tap.start(event);
      const action = (event.target as Element).closest<HTMLButtonElement>("button[data-document-action]");
      pointer = {
        id: event.pointerId,
        type: event.pointerType,
        x: event.clientX,
        y: event.clientY,
        left: track.scrollLeft,
        dragging: false,
        action,
      };
    };
    const move = (event: PointerEvent) => {
      if (!pointer || pointer.id !== event.pointerId) return;
      tap.move(event);
      if (pointer.type !== "mouse" || track.scrollWidth <= track.clientWidth) return;
      const dx = event.clientX - pointer.x,
        dy = event.clientY - pointer.y;
      if (!pointer.dragging && Math.abs(dx) > TAP_MOVE_THRESHOLD && Math.abs(dx) >= Math.abs(dy)) {
        pointer.dragging = true;
        suppressClick = true;
        track.dataset.dragging = "true";
        track.setPointerCapture(event.pointerId);
      }
      if (pointer.dragging) {
        event.preventDefault();
        track.scrollLeft = pointer.left - dx;
      }
    };
    const finish = (event: PointerEvent) => {
      if (!pointer || pointer.id !== event.pointerId) return;
      const active = pointer;
      suppressClick = !tap.finish(event) || pointer.dragging || suppressClick;
      pointer = null;
      delete track.dataset.dragging;
      if (track.hasPointerCapture(event.pointerId)) track.releasePointerCapture(event.pointerId);
      // Chromium may omit click on the first touch tap after native scrolling.
      // Complete an actual tap at pointerup; guard its compatibility replay even
      // if opening a dialog moves the event target outside this strip.
      if (active.type !== "mouse" && !suppressClick && active.action && !active.action.disabled) {
        suppressClick = true;
        event.preventDefault();
        active.action.focus({ preventScroll: true });
        active.action.click();
      }
    };
    const cancel = () => {
      if (pointer) suppressClick = true;
      const id = pointer?.id;
      pointer = null;
      tap.cancel();
      delete track.dataset.dragging;
      if (id !== undefined && track.hasPointerCapture(id)) track.releasePointerCapture(id);
    };
    const scroll = () => {
      if (pointer && track.scrollLeft !== pointer.left) suppressClick = true;
    };
    const click = (event: MouseEvent) => {
      if (event.detail === 0 || !suppressClick) return; // Keep keyboard activation.
      suppressClick = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const resetClick = () => {
      suppressClick = false;
    };
    const mouseDown = (event: MouseEvent) => {
      if (suppressClick && event.detail !== 0) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    track.addEventListener("wheel", wheel, { passive: false });
    track.addEventListener("pointerdown", down, true);
    track.addEventListener("scroll", scroll, { passive: true });
    document.addEventListener("pointerdown", resetClick, true);
    document.addEventListener("mousedown", mouseDown, true);
    document.addEventListener("click", click, true);
    document.addEventListener("pointermove", move, { passive: false, capture: true });
    document.addEventListener("pointerup", finish, true);
    document.addEventListener("pointercancel", cancel, true);
    track.addEventListener("lostpointercapture", cancel);
    view.addEventListener("blur", cancel);
    return () => {
      resize.disconnect();
      mutation.disconnect();
      cancel();
      track.removeEventListener("wheel", wheel);
      track.removeEventListener("pointerdown", down, true);
      track.removeEventListener("scroll", scroll);
      document.removeEventListener("pointerdown", resetClick, true);
      document.removeEventListener("mousedown", mouseDown, true);
      document.removeEventListener("click", click, true);
      document.removeEventListener("pointermove", move, true);
      document.removeEventListener("pointerup", finish, true);
      document.removeEventListener("pointercancel", cancel, true);
      track.removeEventListener("lostpointercapture", cancel);
      view.removeEventListener("blur", cancel);
    };
  }, []);
  return (
    <AttachmentGroup
      ref={element}
      role="region"
      aria-label={label}
      tabIndex={0}
      className="snap-none data-[scrollable=true]:cursor-grab data-[dragging=true]:cursor-grabbing data-[dragging=true]:select-none"
    >
      {children}
    </AttachmentGroup>
  );
}
