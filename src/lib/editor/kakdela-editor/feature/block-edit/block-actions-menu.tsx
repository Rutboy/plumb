"use client";

import { editorText } from "@/i18n";
import { autoUpdate, computePosition, flip, offset, shift } from "@floating-ui/dom";
import type { EditorView } from "@milkdown/kit/prose/view";
import { ArrowDown, ArrowDownToLine, ArrowUp, Copy, ListChecks, ListEnd, MoveVertical, Trash2 } from "lucide-react";
import { Fragment, useLayoutEffect, useRef, type RefObject } from "react";
import { createPortal } from "react-dom";

import { getEditorViewportSnapshot, subscribeEditorViewport } from "@/components/editor-visual-viewport";
import { Button } from "@/components/ui/button";
import {
  blockTargetLabel,
  closeBlockActions,
  getBlockActionItems,
  getBlockActions,
  runBlockAction,
  type BlockActionsPresentation,
} from "./block-actions";
import { mobileBlockMenuBounds } from "./menu/mobile";

export const blockActionsLabel = () => editorText("Действия блока");

const actionPresentation = {
  "move-up": {
    Icon: ArrowUp,
    get label() {
      return editorText("Переместить выше");
    },
  },
  "move-down": {
    Icon: ArrowDown,
    get label() {
      return editorText("Переместить ниже");
    },
  },
  "whole-list": {
    Icon: ListChecks,
    get label() {
      return editorText("Выбрать весь список");
    },
  },
  "select-neighbors": {
    Icon: ListEnd,
    get label() {
      return editorText("Выделить соседние блоки");
    },
  },
  "choose-destination": {
    Icon: ArrowDownToLine,
    get label() {
      return editorText("Выбрать место");
    },
  },
  duplicate: {
    Icon: Copy,
    get label() {
      return editorText("Дублировать");
    },
  },
  "remove-note-file": {
    Icon: Trash2,
    get label() {
      return editorText("Удалить блок");
    },
  },
};

export function BlockActionsMenu({
  view,
  presentation,
  trigger,
  id,
}: {
  view: EditorView;
  presentation: BlockActionsPresentation;
  trigger: RefObject<HTMLButtonElement | null>;
  id: string;
}) {
  const popup = useRef<HTMLDivElement>(null);
  const menu = getBlockActions(view.state)?.menu;
  const open = view.editable && menu?.presentation === presentation;
  const keyboard = menu?.keyboard;
  const compact = presentation === "compact";

  useLayoutEffect(() => {
    const element = popup.current;
    const anchor = trigger.current;
    const ownerWindow = view.dom.ownerDocument.defaultView;
    if (!open || !element || !anchor || !ownerWindow) return;

    const position = () => {
      if (compact) {
        const bounds = mobileBlockMenuBounds(getEditorViewportSnapshot(ownerWindow));
        const panel = anchor.closest(".milkdown-top-bar")?.getBoundingClientRect();
        const left = panel?.width ? Math.max(bounds.left, panel.left + 8) : bounds.left;
        const right = panel?.width ? Math.min(bounds.left + bounds.width, panel.right - 8) : bounds.left + bounds.width;
        Object.assign(element.style, {
          left: `${left}px`,
          top: `${bounds.top}px`,
          width: `${Math.max(0, right - left)}px`,
          maxHeight: `${bounds.maxHeight}px`,
        });
      } else {
        void computePosition(anchor, element, {
          strategy: "fixed",
          placement: "bottom-end",
          middleware: [offset(4), flip(), shift({ padding: 8 })],
        }).then(({ x, y }) => {
          if (element.isConnected)
            Object.assign(element.style, { left: `${x}px`, top: `${y}px`, visibility: "visible" });
        });
      }
    };
    const stopPositioning = autoUpdate(anchor, element, position);
    const stopViewport = compact ? subscribeEditorViewport(ownerWindow, position) : undefined;
    return () => {
      stopPositioning();
      stopViewport?.();
      const ownerDocument = view.dom.ownerDocument;
      if (element.contains(ownerDocument.activeElement))
        queueMicrotask(() => {
          if (!view.isDestroyed && view.editable && ownerDocument.activeElement === ownerDocument.body) view.focus();
        });
    };
  }, [compact, open, trigger, view]);

  const title = open && menu ? blockTargetLabel(menu.target) : null;
  useLayoutEffect(() => {
    if (!keyboard || !title) return;
    const element = popup.current;
    (element?.querySelector<HTMLElement>('[role="menuitem"]') ?? element)?.focus({ preventScroll: true });
  }, [keyboard, title]);

  if (!open || !menu) return compact ? null : <BlockRangeStatus view={view} desktop />;
  const items = getBlockActionItems(view);

  return createPortal(
    <div
      ref={popup}
      id={id}
      data-block-actions-control
      className={`kakdela-editor editor-block-actions-menu${compact ? " editor-block-mobile-menu" : ""}`}
      role={items.length ? "menu" : "dialog"}
      tabIndex={-1}
      aria-label={`${blockActionsLabel()} · ${title}`}
      onMouseDown={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key === "Tab") {
          // Start native Tab traversal at the trigger's position in the editor.
          trigger.current?.focus({ preventScroll: true });
          closeBlockActions(view);
          return;
        }
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'));
        const index = items.indexOf(view.dom.ownerDocument.activeElement as HTMLElement);
        const next =
          event.key === "ArrowDown"
            ? (index + 1) % items.length
            : event.key === "ArrowUp"
              ? index < 0
                ? items.length - 1
                : (index + items.length - 1) % items.length
              : event.key === "Home"
                ? 0
                : event.key === "End"
                  ? items.length - 1
                  : -1;
        if (items[next]) {
          event.preventDefault();
          items[next].focus({ preventScroll: true });
        }
      }}
    >
      <div className="editor-block-actions-label" aria-live="polite">
        {title}
      </div>
      {items.map(({ id: action, disabled, reason }, index) => {
        const { Icon, label } = actionPresentation[action];
        return (
          <Fragment key={action}>
            {items[index - 1]?.id === "choose-destination" && (
              <div role="separator" className="editor-block-mobile-separator" />
            )}
            <Button
              type="button"
              variant="ghost"
              role="menuitem"
              aria-disabled={disabled || undefined}
              aria-label={reason ? label : undefined}
              aria-describedby={reason ? `${id}-${action}-reason` : undefined}
              tabIndex={-1}
              className={
                action === "remove-note-file"
                  ? "editor-block-action-item text-destructive-action-foreground hover:text-destructive-action-foreground"
                  : "editor-block-action-item"
              }
              onClick={() => {
                if (!runBlockAction(view, action)) return;
                if ((action === "select-neighbors" || action === "choose-destination") && !view.hasFocus())
                  view.focus();
              }}
            >
              <Icon aria-hidden="true" />
              {reason ? (
                <span>
                  {label}
                  <small id={`${id}-${action}-reason`} className="editor-block-action-reason">
                    {reason}
                  </small>
                </span>
              ) : (
                label
              )}
            </Button>
          </Fragment>
        );
      })}
    </div>,
    view.dom.ownerDocument.body,
  );
}

export function BlockRangeStatus({ view, desktop = false }: { view: EditorView; desktop?: boolean }) {
  const { picker, moving, selected, menu } = getBlockActions(view.state) ?? {};
  const statusRef = useRef<HTMLDivElement>(null);
  const ownerDocument = view.dom.ownerDocument;
  const presentation = desktop ? "desktop" : "compact";
  const placement = moving?.presentation === presentation ? moving : undefined;
  const range = picker?.presentation === presentation ? picker : undefined;
  const showingDesktop = desktop && Boolean(placement || range);
  useLayoutEffect(() => {
    const element = statusRef.current;
    if (!showingDesktop || !element) return;
    const container = view.dom.closest("[data-editor-scroll-container]");
    return autoUpdate(view.dom, element, () => {
      const rect = view.dom.getBoundingClientRect();
      const bounds = container?.getBoundingClientRect();
      const left = Math.max(8, rect.left, bounds?.left ?? 0);
      const right = Math.min(ownerDocument.documentElement.clientWidth - 8, rect.right, bounds?.right ?? rect.right);
      element.style.left = `${left}px`;
      element.style.top = `${Math.max(8, rect.top, bounds?.top ?? 0) + 8}px`;
      element.style.width = `${Math.max(0, right - left)}px`;
    });
  }, [showingDesktop, view, ownerDocument]);

  const target = placement?.source ?? range?.anchor;
  if (!view.editable || !target) {
    return !desktop && selected && !menu ? (
      <span className="sr-only" role="status">
        {blockTargetLabel(selected)}
      </span>
    ) : null;
  }
  const node = target.$from.parent.child(target.startIndex);
  const scope = blockTargetLabel(target);
  const caption =
    target.endIndex === target.startIndex + 1 && node.isTextblock ? node.textContent.slice(0, 100) : scope;
  const status = (
    <div
      ref={statusRef}
      className={
        desktop
          ? "kakdela-editor editor-block-range-status editor-block-move-status-desktop"
          : "editor-block-range-status"
      }
      data-block-actions-control
    >
      {placement ? <MoveVertical aria-hidden="true" /> : <ListEnd aria-hidden="true" />}
      <div role="status">
        <strong>{placement ? editorText("Выберите место") : editorText("Выделить соседние блоки")}</strong>
        <span>
          {placement ? editorText("Переносим") : editorText("Начало")} · {caption || scope}
        </span>
      </div>
      <Button
        type="button"
        variant="ghost"
        className="editor-block-range-cancel"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          closeBlockActions(view, !placement);
          if (view.editable && !view.hasFocus()) view.focus();
        }}
      >
        {editorText("Отмена")}
      </Button>
    </div>
  );
  return desktop ? createPortal(status, view.dom.parentElement ?? ownerDocument.body) : status;
}
