"use client";

import { useRef, useState, type ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { createTapTracker } from "@/lib/ui/pointer-tap";

const pendingCompatibility = new WeakMap<Document, () => void>();
function suppressCompatibilityActivation(document: Document) {
  pendingCompatibility.get(document)?.();
  const cleanup = () => {
    document.removeEventListener("click", click, true);
    document.removeEventListener("mousedown", mouseDown, true);
    document.removeEventListener("pointerdown", cleanup, true);
    document.removeEventListener("keydown", cleanup, true);
    clearTimeout(timer);
    pendingCompatibility.delete(document);
  };
  const click = (event: globalThis.MouseEvent) => {
    if (event.detail === 0) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    cleanup();
  };
  const mouseDown = (event: globalThis.MouseEvent) => event.preventDefault();
  const timer = setTimeout(cleanup, 1000);
  document.addEventListener("click", click, true);
  document.addEventListener("mousedown", mouseDown, true);
  document.addEventListener("pointerdown", cleanup, true);
  document.addEventListener("keydown", cleanup, true);
  pendingCompatibility.set(document, cleanup);
}

// New shell controls use the product's gesture recognizer. Chromium can omit
// the compatibility click after native scrolling; valid touch release still
// activates once. Never cancel pointer/touch events: native pan remains intact.
export function NavigationButton({
  onClick,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onPointerLeave,
  onLostPointerCapture,
  onMouseDown,
  ...props
}: ComponentProps<typeof Button>) {
  const [tracker] = useState(createTapTracker);
  const touch = useRef(false);
  const activated = useRef(false);
  // DropdownMenuTrigger already owns the same touch recognizer through Slot.
  if ("data-slot" in props && props["data-slot"] === "dropdown-menu-trigger") {
    return (
      <Button
        {...props}
        onClick={onClick}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onPointerLeave={onPointerLeave}
        onLostPointerCapture={onLostPointerCapture}
        onMouseDown={onMouseDown}
      />
    );
  }
  return (
    <Button
      {...props}
      onPointerDown={(event) => {
        activated.current = false;
        touch.current = event.pointerType === "touch" || event.pointerType === "pen";
        tracker.cancel();
        onPointerDown?.(event);
        if (touch.current && !props.disabled && !event.defaultPrevented && event.isPrimary && event.button === 0)
          tracker.start(event);
      }}
      onPointerMove={(event) => {
        tracker.move(event);
        onPointerMove?.(event);
      }}
      onPointerUp={(event) => {
        onPointerUp?.(event);
        const bounds = event.currentTarget.getBoundingClientRect();
        if (
          !touch.current ||
          !tracker.finish(event) ||
          event.defaultPrevented ||
          props.disabled ||
          event.clientX < bounds.left ||
          event.clientX > bounds.right ||
          event.clientY < bounds.top ||
          event.clientY > bounds.bottom
        )
          return;
        activated.current = true;
        // Selection can unmount the button/menu before the browser's later click.
        // Suppress that compatibility activation at the document, so it cannot
        // click through to the note/calendar newly revealed at the same position.
        suppressCompatibilityActivation(event.currentTarget.ownerDocument);
        event.currentTarget.click();
      }}
      onPointerCancel={(event) => {
        tracker.cancel();
        activated.current = false;
        onPointerCancel?.(event);
      }}
      onPointerLeave={(event) => {
        tracker.cancel();
        onPointerLeave?.(event);
      }}
      onLostPointerCapture={(event) => {
        tracker.cancel();
        onLostPointerCapture?.(event);
      }}
      onMouseDown={(event) => {
        onMouseDown?.(event);
        if (touch.current && activated.current) event.preventDefault();
      }}
      onClick={(event) => {
        if (activated.current && event.detail > 0) {
          event.preventDefault();
          return;
        }
        onClick?.(event);
      }}
    />
  );
}
