import { editorText } from "@/i18n";
import type { Ctx } from "@milkdown/kit/ctx";
import type { EditorView } from "@milkdown/kit/prose/view";

import { editorCtx, EditorStatus, editorViewCtx } from "@milkdown/kit/core";
import { Check, Ellipsis } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";
import { createPortal } from "react-dom";
import clsx from "clsx";

import {
  getEditorViewportSnapshot,
  subscribeEditorViewport,
} from "@/components/editor-visual-viewport";
import type { TopBarFeatureConfig } from ".";
import { closeBlockActions, getBlockActions, getBlockActionsPopupRole, openBlockActions } from "../block-edit/block-actions";
import { BlockActionsMenu, BlockRangeStatus, blockActionsLabel } from "../block-edit/block-actions-menu";
import { menuAPI } from "../block-edit/menu";

import {
  getGroups,
  type TopBarItem,
  type TopBarSelector,
  type TopBarSelectorOption,
} from "./config";
import { getTopBarDropdownPosition } from "./dropdown-position";
import {
  createPointerTapGesture,
  createPointerTapGestureState,
  installPointerTapClickGuard,
} from "./pointer-tap";

type TopBarProps = {
  ctx: Ctx;
  view: EditorView;
  version: number;
  config?: TopBarFeatureConfig;
};

export function TopBar({ ctx, view, version, config }: TopBarProps) {
  const id = useId();
  // PluginView.update changes this prop to synchronously bridge editor state.
  void version;
  const [openSelectorKey, setOpenSelectorKey] = useState<string | null>(null);
  const [blockMenuOpen, setBlockMenuOpen] = useState(false);
  const [dropdownStyle, setDropdownStyle] = useState<CSSProperties | null>(null);
  const actionsTrigger = useRef<HTMLButtonElement>(null);
  const openSelectorKeyRef = useRef(openSelectorKey);
  const [tapGestureState] = useState(createPointerTapGestureState);
  const [selectorButtons] = useState(() => new Map<string, HTMLButtonElement>());
  const [tapGestures] = useState(
    () => new Map<string, ReturnType<typeof createPointerTapGesture>>(),
  );
  const positionFrame = useRef<number | null>(null);
  const ownerDocument = view.dom.ownerDocument;
  const ownerWindow = ownerDocument.defaultView ?? window;

  useEffect(() => installPointerTapClickGuard(ownerDocument, tapGestureState), [ownerDocument, tapGestureState]);

  const isReady = () => ctx.get(editorCtx).status === EditorStatus.Created;
  const checkActive = (checker: TopBarItem["active"]) => (
    isReady() ? checker(ctx) : false
  );
  const getSelectorLabel = (selector: TopBarSelector) => (
    isReady() ? selector.activeLabel(ctx) : selector.options[0]?.label ?? ""
  );

  const getTapGesture = (
    key: string,
    action: () => void,
    options?: { stopPropagation?: boolean },
  ) => {
    const existing = tapGestures.get(key);
    if (existing) return existing;

    const gesture = createPointerTapGesture(action, options, tapGestureState);
    tapGestures.set(key, gesture);
    return gesture;
  };

  const updateDropdownPosition = useCallback(() => {
    const key = openSelectorKeyRef.current;
    const button = key ? selectorButtons.get(key) : null;
    if (!button) {
      setDropdownStyle(null);
      return;
    }

    const position = getTopBarDropdownPosition(
      button.getBoundingClientRect(),
      getEditorViewportSnapshot(ownerWindow),
    );
    setDropdownStyle({
      left: `${position.left}px`,
      top: `${position.top}px`,
      width: `${position.width}px`,
      maxHeight: `${position.maxHeight}px`,
    });
  }, [ownerWindow, selectorButtons]);

  const scheduleDropdownPosition = useCallback(() => {
    if (!openSelectorKeyRef.current || positionFrame.current !== null) return;
    positionFrame.current = ownerWindow.requestAnimationFrame(() => {
      positionFrame.current = null;
      updateDropdownPosition();
    });
  }, [ownerWindow, updateDropdownPosition]);

  const closeSelector = useCallback(() => {
    setOpenSelectorKey(null);
    setDropdownStyle(null);
  }, []);

  const toggleSelector = useCallback((itemKey: string) => {
    setDropdownStyle(null);
    setOpenSelectorKey((current) => current === itemKey ? null : itemKey);
  }, []);

  useLayoutEffect(() => {
    openSelectorKeyRef.current = openSelectorKey;
    if (openSelectorKey) updateDropdownPosition();
  }, [openSelectorKey, updateDropdownPosition]);

  useEffect(() => {
    const clickOutside = (event: globalThis.PointerEvent) => {
      const target = event.target;
      if (!(target instanceof ownerWindow.Element)) return;
      if (target.closest(".top-bar-heading-selector, .top-bar-heading-dropdown")) return;
      closeSelector();
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && openSelectorKeyRef.current) {
        event.preventDefault();
        closeSelector();
      }
    };

    ownerDocument.addEventListener("pointerdown", clickOutside);
    ownerDocument.addEventListener("keydown", escape);
    ownerDocument.addEventListener("scroll", scheduleDropdownPosition, true);
    const unsubscribeViewport = subscribeEditorViewport(
      ownerWindow,
      scheduleDropdownPosition,
    );
    return () => {
      ownerDocument.removeEventListener("pointerdown", clickOutside);
      ownerDocument.removeEventListener("keydown", escape);
      ownerDocument.removeEventListener("scroll", scheduleDropdownPosition, true);
      unsubscribeViewport();
      if (positionFrame.current !== null) {
        ownerWindow.cancelAnimationFrame(positionFrame.current);
        positionFrame.current = null;
      }
      selectorButtons.clear();
      tapGestures.clear();
    };
  }, [
    closeSelector,
    ownerDocument,
    ownerWindow,
    scheduleDropdownPosition,
    selectorButtons,
    tapGestures,
  ]);

  const renderSelectorOption = (
    itemKey: string,
    option: TopBarSelectorOption,
    index: number,
    activeLabel: string,
  ) => {
    const selected = activeLabel === option.label;
    const optionGesture = getTapGesture(
      `selector-option:${itemKey}:${index}`,
      () => {
        closeSelector();
        option.onSelect(ctx);
      },
      { stopPropagation: true },
    );
    const OptionIcon = option.icon;

    return (
      <button
        key={`${itemKey}-${index}`}
        type="button"
        className={clsx("top-bar-heading-option", selected && "active")}
        role="menuitemradio"
        aria-checked={selected}
        data-selected={selected ? "true" : "false"}
        onPointerDown={(event: PointerEvent<HTMLButtonElement>) => optionGesture.onPointerDown(event.nativeEvent)}
        onPointerMove={(event: PointerEvent<HTMLButtonElement>) => optionGesture.onPointerMove(event.nativeEvent)}
        onPointerUp={(event: PointerEvent<HTMLButtonElement>) => optionGesture.onPointerUp(event.nativeEvent)}
        onPointerCancel={(event: PointerEvent<HTMLButtonElement>) => optionGesture.onPointerCancel(event.nativeEvent)}
        onClick={(event: MouseEvent<HTMLButtonElement>) => optionGesture.onClick(event.nativeEvent)}
      >
        <OptionIcon className="top-bar-heading-option-icon" aria-hidden="true" />
        <span>{option.label}</span>
        {selected && (
          <Check className="top-bar-heading-option-check" aria-hidden="true" />
        )}
      </button>
    );
  };

  const renderSelector = (itemKey: string, selector: TopBarSelector) => {
    const isOpen = openSelectorKey === itemKey;
    const activeLabel = getSelectorLabel(selector);
    const selectorGesture = getTapGesture(
      `selector:${itemKey}`,
      () => toggleSelector(itemKey),
      { stopPropagation: true },
    );
    const ChevronIcon = selector.chevronIcon;
    const ActiveIcon = isReady() ? selector.activeIcon(ctx) : selector.options[0]?.icon;
    const dropdownId = `${id}-top-bar-${itemKey}-menu`;

    return (
      <div key={itemKey} className="top-bar-heading-selector">
        <button
          type="button"
          className="top-bar-heading-button"
          ref={(element) => {
            if (element) selectorButtons.set(itemKey, element);
            else selectorButtons.delete(itemKey);
          }}
          title={`${selector.label}: ${activeLabel}`}
          aria-label={selector.label}
          aria-describedby={`${dropdownId}-value`}
          aria-haspopup="menu"
          aria-expanded={isOpen}
          aria-controls={isOpen ? dropdownId : undefined}
          onPointerDown={(event) => selectorGesture.onPointerDown(event.nativeEvent)}
          onPointerMove={(event) => selectorGesture.onPointerMove(event.nativeEvent)}
          onPointerUp={(event) => selectorGesture.onPointerUp(event.nativeEvent)}
          onPointerCancel={(event) => selectorGesture.onPointerCancel(event.nativeEvent)}
          onClick={(event) => selectorGesture.onClick(event.nativeEvent)}
        >
          {ActiveIcon && <ActiveIcon className="top-bar-heading-icon" aria-hidden="true" />}
          <span id={`${dropdownId}-value`} className="top-bar-heading-label sr-only">{activeLabel}</span>
          {ChevronIcon && (
            <span className="top-bar-chevron">
              <ChevronIcon aria-hidden="true" />
            </span>
          )}
        </button>
        {isOpen && dropdownStyle && createPortal(
          <div
            id={dropdownId}
            className="kakdela-editor top-bar-heading-dropdown"
            role="menu"
            aria-label={selector.label}
            style={dropdownStyle}
            onMouseDown={(event) => event.preventDefault()}
            onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
              if (event.key !== "Escape") return;
              event.preventDefault();
              closeSelector();
              selectorButtons.get(itemKey)?.focus({ preventScroll: true });
            }}
          >
            {selector.options.map((option, index) => (
              renderSelectorOption(itemKey, option, index, activeLabel)
            ))}
          </div>,
          ownerDocument.body,
        )}
      </div>
    );
  };

  const renderButton = (
    item: TopBarItem & { key: string; onRun: (editorContext: Ctx) => void },
  ) => {
    const active = checkActive(item.active);
    const disabled = item.disabled ? !isReady() || item.disabled(ctx) : false;
    const gesture = getTapGesture(`item:${item.key}`, () => {
      // Cached gestures must check the current state, including a history or
      // readonly change between pointerdown and pointerup.
      if (!isReady() || !view.editable || item.disabled?.(ctx)) return;
      item.onRun(ctx);
    });
    const ItemIcon = item.icon;
    return (
      <button
        key={item.key}
        type="button"
        className={clsx("top-bar-item", active && "active")}
        title={item.label}
        aria-label={item.label}
        disabled={disabled}
        data-top-bar-action={item.key}
        aria-haspopup={item.key === "add-block" ? "menu" : undefined}
        aria-expanded={item.key === "add-block" ? blockMenuOpen : undefined}
        aria-pressed={item.isToggle ? active : undefined}
        onPointerDown={(event) => {
          if (disabled) event.preventDefault();
          else gesture.onPointerDown(event.nativeEvent);
        }}
        onPointerMove={(event) => gesture.onPointerMove(event.nativeEvent)}
        onPointerUp={(event) => gesture.onPointerUp(event.nativeEvent)}
        onPointerCancel={(event) => gesture.onPointerCancel(event.nativeEvent)}
        onClick={(event) => gesture.onClick(event.nativeEvent)}
      >
        <ItemIcon aria-hidden="true" />
      </button>
    );
  };

  const editorView = isReady() ? ctx.get(editorViewCtx) : null;
  if (editorView && !editorView.editable) return null;

  const groups = getGroups(config, ctx, setBlockMenuOpen);
  const items = groups.flatMap((group) => group.items);
  const addButton = items.find((item) => item.key === "add-block");
  const blockActions = getBlockActions(view.state);
  const actionsOpen = blockActions?.menu?.presentation === "compact";
  const actionsPopupRole = getBlockActionsPopupRole(view.state, "compact");
  const actionsId = `${id}-block-actions`;
  const actionsGesture = getTapGesture("block-actions", () => {
    if (!isReady() || !view.editable || view.composing) return;
    if (getBlockActions(view.state)?.menu?.presentation === "compact") {
      closeBlockActions(view);
      if (!view.hasFocus()) view.focus();
      return;
    }
    closeSelector();
    ctx.get(menuAPI.key).hide();
    const focused = ownerDocument.activeElement;
    const keyboard = focused?.getAttribute("data-top-bar-action") === "block-actions"
      && view.dom.parentElement?.contains(focused);
    openBlockActions(view, "compact", undefined, keyboard);
  });
  const renderItem = (item: (typeof items)[number]) => {
    if (item.selector) return renderSelector(item.key, item.selector);
    if (!item.onRun) return null;
    return renderButton(item as TopBarItem & {
      key: string;
      onRun: (editorContext: Ctx) => void;
    });
  };
  return (
    <>
      <div className="top-bar-inner">
        <div className="top-bar-tools" role="group" aria-label={editorText("Инструменты форматирования")}>
          <div className="top-bar-tools-row">
            {items.filter((item) => item.key !== "add-block").map(renderItem)}
          </div>
        </div>
        {addButton && (
          <button
            ref={actionsTrigger}
            type="button"
            className="top-bar-item"
            data-top-bar-action="block-actions"
            data-block-actions-control
            aria-label={blockActionsLabel()}
            title={blockActionsLabel()}
            aria-haspopup={actionsPopupRole}
            aria-expanded={actionsOpen}
            aria-controls={actionsOpen ? actionsId : undefined}
            disabled={Boolean(blockActions?.picker || blockActions?.moving) || !actionsPopupRole}
            onPointerDown={(event) => actionsGesture.onPointerDown(event.nativeEvent)}
            onPointerMove={(event) => actionsGesture.onPointerMove(event.nativeEvent)}
            onPointerUp={(event) => actionsGesture.onPointerUp(event.nativeEvent)}
            onPointerCancel={(event) => actionsGesture.onPointerCancel(event.nativeEvent)}
            onClick={(event) => actionsGesture.onClick(event.nativeEvent)}
          >
            <Ellipsis aria-hidden="true" />
          </button>
        )}
        {addButton && renderItem(addButton)}
      </div>
      {addButton && <BlockActionsMenu view={view} presentation="compact" trigger={actionsTrigger} id={actionsId} />}
      <BlockRangeStatus view={view} />
    </>
  );
}
