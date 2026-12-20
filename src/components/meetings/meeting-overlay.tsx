"use client";

import { editorText } from "@/i18n";
import { useCallback, useEffect, useId, type ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Popover, PopoverAnchor, PopoverContent, PopoverTitle } from "@/components/ui/popover";
import { getEditorViewportSnapshot, subscribeEditorViewport } from "@/components/editor-visual-viewport";
import styles from "./meetings.module.css";

export type MeetingAnchor = { getBoundingClientRect(): DOMRect; contextElement?: Element };
export type MeetingPresentation = { anchor: MeetingAnchor | null; side?: "right" | "bottom"; returnFocus(): void };

export function MeetingOverlay({
  presentation,
  title,
  leading,
  actions,
  locked,
  onClose,
  closeLabel = editorText("Закрыть"),
  children,
}: {
  presentation: MeetingPresentation;
  title: string;
  leading?: ReactNode;
  actions?: ReactNode;
  locked: boolean;
  onClose(): void;
  closeLabel?: string;
  children: ReactNode;
}) {
  const headingId = useId();
  const { anchor, side = "right", returnFocus } = presentation;
  useEffect(() => {
    if (!anchor || !locked) return;
    const suppressOutsideClick = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest("[data-meeting-overlay]")) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("click", suppressOutsideClick, true);
    return () => window.removeEventListener("click", suppressOutsideClick, true);
  }, [anchor, locked]);
  const bindViewport = useCallback((target: HTMLDivElement | null) => {
    const ownerWindow = target?.ownerDocument.defaultView;
    if (!target || !ownerWindow) return;
    const update = ({ height, offsetTop }: ReturnType<typeof getEditorViewportSnapshot>) => {
      target.style.setProperty("--meeting-viewport-height", `${height}px`);
      target.style.setProperty("--meeting-viewport-center", `${offsetTop + height / 2}px`);
    };
    update(getEditorViewportSnapshot(ownerWindow));
    return subscribeEditorViewport(ownerWindow, update);
  }, []);
  const openChanged = (open: boolean) => {
    if (!open && !locked) onClose();
  };
  const onCloseAutoFocus = (event: Event) => {
    event.preventDefault();
    // A replacement meeting surface can already own focus by the time Radix
    // runs its deferred cleanup.
    if (!document.activeElement?.closest("[data-meeting-overlay]")) returnFocus();
  };
  const heading = (
    <div className={styles.overlayHeader}>
      {leading}
      {anchor ? (
        <PopoverTitle id={headingId} className={styles.overlayTitle}>
          {title}
        </PopoverTitle>
      ) : (
        <DialogTitle className={styles.overlayTitle}>{title}</DialogTitle>
      )}
      {actions}
      <Button variant="ghost" size="icon" aria-label={closeLabel} disabled={locked} onClick={onClose}>
        <X aria-hidden="true" />
      </Button>
    </div>
  );
  if (anchor)
    return (
      <Popover open onOpenChange={openChanged}>
        <PopoverAnchor virtualRef={{ current: anchor }} />
        <PopoverContent
          data-meeting-overlay=""
          aria-labelledby={headingId}
          side={side}
          align="start"
          sideOffset={12}
          collisionPadding={16}
          className={`${styles.quickPopover} ${styles.colors}`}
          onCloseAutoFocus={onCloseAutoFocus}
          onFocusOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => {
            if (locked) event.preventDefault();
          }}
        >
          {heading}
          {children}
        </PopoverContent>
      </Popover>
    );
  return (
    <Dialog open onOpenChange={openChanged}>
      <DialogContent
        data-meeting-overlay=""
        ref={bindViewport}
        showCloseButton={false}
        aria-describedby={undefined}
        overlayClassName="supports-backdrop-filter:backdrop-blur-none"
        className={`${styles.quickDialog} ${styles.colors}`}
        onCloseAutoFocus={onCloseAutoFocus}
        onEscapeKeyDown={(event) => {
          if (locked) event.preventDefault();
        }}
      >
        {heading}
        {children}
      </DialogContent>
    </Dialog>
  );
}
