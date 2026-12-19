"use client";

import { editorText } from "@/i18n";
import { useEffect, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { EditorViewportSnapshot } from "@/components/editor-visual-viewport";

/** A fraction of the visible area, never an assumed keyboard height. */
export function mobileBlockMenuBounds(viewport: EditorViewportSnapshot) {
  const gap = Math.min(8, viewport.width / 2, viewport.height / 2);
  return {
    left: viewport.offsetLeft + gap,
    top: viewport.offsetTop + viewport.height - gap,
    width: Math.max(0, viewport.width - gap * 2),
    maxHeight: Math.max(0, (viewport.height - gap * 2) * 0.65),
  };
}

/** Non-modal: no focus trap, scroll lock, autofocus or keyboard dismissal. */
export function MobileBlockMenu({
  children,
  viewport,
  ownerDocument,
  host,
  contentRef,
  hide,
  invocation,
}: {
  children: ReactNode;
  viewport: EditorViewportSnapshot;
  ownerDocument: Document;
  host: RefObject<HTMLDivElement | null>;
  contentRef: (element: HTMLDivElement | null) => void;
  hide: () => void;
  invocation: "slash" | "button";
}) {
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (!host.current?.contains(event.target as Node)) hide();
    };
    ownerDocument.addEventListener("pointerdown", outside, true);
    ownerDocument.defaultView?.addEventListener("popstate", hide);
    return () => {
      ownerDocument.removeEventListener("pointerdown", outside, true);
      ownerDocument.defaultView?.removeEventListener("popstate", hide);
    };
  }, [hide, host, ownerDocument]);

  return createPortal(
    <div
      ref={contentRef}
      role="menu"
      aria-label={editorText("Добавить блок")}
      className="kakdela-editor editor-block-type-menu editor-block-add-menu editor-block-mobile-menu milkdown-slash-menu"
      data-show="true"
      data-invocation={invocation}
      data-presentation="mobile"
      style={{ ...mobileBlockMenuBounds(viewport), minWidth: 0 }}
      onMouseDown={(event) => event.preventDefault()}
    >
      {children}
    </div>,
    ownerDocument.body,
  );
}
