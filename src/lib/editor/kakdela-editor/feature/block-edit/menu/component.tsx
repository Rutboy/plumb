import { editorText } from "@/i18n";
("use client");

import type { Ctx } from "@milkdown/kit/ctx";
import { editorViewCtx } from "@milkdown/kit/core";
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { EditorViewportSnapshot } from "@/components/editor-visual-viewport";
import type { BlockEditFeatureConfig } from "..";
import { getGroups } from "./config";
import { createBlockMenuTap } from "./pointer-tap";
import { MobileBlockMenu } from "./mobile";
import type { SlashMenuItem } from "./utils";

type MenuProps = {
  ctx: Ctx;
  show: boolean;
  filter: string;
  hide: () => void;
  config?: BlockEditFeatureConfig;
  boundary: HTMLElement;
  viewport: EditorViewportSnapshot;
  onContentChange: (content: HTMLDivElement | null) => void;
  invocation: "slash" | "button";
  prepareInsertion?: (kind?: SlashMenuItem["kind"]) => number | null | undefined;
};

/** The original + dropdown, shared by the handle and slash shortcut. */
export function Menu({
  ctx,
  show,
  filter,
  hide,
  config,
  boundary,
  viewport,
  onContentChange,
  invocation,
  prepareInsertion,
}: MenuProps) {
  const host = useRef<HTMLDivElement | null>(null);
  const groupInfo = useMemo(() => getGroups(filter, config, ctx), [config, ctx, filter]);
  const [selection, setSelection] = useState({ filter, index: invocation === "slash" ? 0 : -1 });
  const selectedIndex = selection.filter === filter ? selection.index : 0;
  const [pressedIndex, setPressedIndex] = useState<number | null>(null);
  // The Milkdown context can release editorViewCtx before React has completed
  // the final PluginView unmount. The boundary remains owned by this view for
  // its whole lifetime, so it is the stable source for window-level listeners.
  const ownerWindow = boundary.ownerDocument.defaultView ?? window;
  const mobile =
    config?.mobileMenu || (ownerWindow.matchMedia?.("(max-width: 520px), (pointer: coarse)").matches ?? false);
  const runByIndex = useCallback(
    (index: number) => {
      const item = groupInfo.groups.flatMap((group) => group.items).at(index);
      if (!item) return;
      const position = item.isPremium?.() ? undefined : prepareInsertion?.(item.kind);
      if (position === null) return;
      hide();
      ctx.get(editorViewCtx).focus();
      item.onRun?.(ctx, position, invocation);
    },
    [ctx, groupInfo.groups, hide, invocation, prepareInsertion],
  );
  const gestures = useMemo(
    () =>
      groupInfo.groups.flatMap((group) => group.items).map((item) => createBlockMenuTap(() => runByIndex(item.index))),
    [groupInfo, runByIndex],
  );

  const selectIndex = useCallback(
    (index: number) => {
      setSelection({ filter, index });
      const menu = host.current;
      const target = menu?.querySelector<HTMLElement>('[data-index="' + index + '"]');
      if (!target || !menu) return;
      const itemRect = target.getBoundingClientRect();
      const menuRect = menu.getBoundingClientRect();
      if (itemRect.top < menuRect.top) menu.scrollTop -= menuRect.top - itemRect.top;
      else if (itemRect.bottom > menuRect.bottom) menu.scrollTop += itemRect.bottom - menuRect.bottom;
    },
    [filter],
  );

  useEffect(() => {
    if (show && groupInfo.size === 0) hide();
  }, [groupInfo.size, hide, show]);

  useEffect(() => {
    if (!show) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      const view = ctx.get(editorViewCtx);
      const focused = view.dom.ownerDocument.activeElement;
      if (
        !view.hasFocus() &&
        !host.current?.contains(focused) &&
        !(invocation === "button" && focused && view.dom.parentElement?.contains(focused))
      )
        return;
      if (!["Escape", "ArrowDown", "ArrowUp", "Home", "End", "Enter", "Tab"].includes(event.key)) return;
      if ((event.key === "Home" || event.key === "End") && (event.ctrlKey || event.metaKey)) return;
      if (event.key === "Tab") {
        hide();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        hide();
        view.focus();
        return;
      }
      if (event.key === "Enter") {
        runByIndex(Math.max(0, selectedIndex));
        return;
      }
      const last = groupInfo.size - 1;
      const next =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? last
            : event.key === "ArrowDown"
              ? Math.min(last, selectedIndex + 1)
              : selectedIndex < 0
                ? last
                : Math.max(0, selectedIndex - 1);
      selectIndex(next);
    };
    ownerWindow.addEventListener("keydown", onKeyDown, { capture: true });
    return () => ownerWindow.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [ctx, groupInfo.size, hide, invocation, ownerWindow, runByIndex, selectIndex, selectedIndex, show]);

  const contentRef = useCallback(
    (content: HTMLDivElement | null) => {
      host.current = content;
      onContentChange(content);
    },
    [onContentChange],
  );

  const Label = mobile ? MobileLabel : DropdownMenuLabel;
  const Separator = mobile ? MobileSeparator : DropdownMenuSeparator;
  const Group = mobile ? MobileGroup : DropdownMenuGroup;
  const RadioGroup = mobile ? MobileRadioGroup : DropdownMenuRadioGroup;
  const contents = (
    <>
      <Label>{editorText("Новый блок")}</Label>
      <RadioGroup value="">
        {groupInfo.groups.map((group, groupIndex) => (
          <Fragment key={group.key}>
            {groupIndex > 0 && <Separator />}
            {group.key !== "text" && group.key !== "list" && <Label>{group.label}</Label>}
            <Group aria-label={group.label}>
              {group.items.map((item) => {
                const Icon = item.icon;
                const premium = item.isPremium?.();
                const gesture = gestures[item.index];
                const common = {
                  className: "editor-block-type-menu-item",
                  "data-index": item.index,
                  "data-selected": selectedIndex === item.index ? "true" : "false",
                  "data-pressed": pressedIndex === item.index ? "true" : undefined,
                  "aria-label": premium ? item.label + editorText("— проверить доступ") : undefined,
                  "aria-haspopup": premium ? ("dialog" as const) : undefined,
                  onSelect: () => runByIndex(item.index),
                  onPointerMove: (event: PointerEvent<HTMLDivElement>) => {
                    gesture.onPointerMove(event.nativeEvent);
                    if (event.pointerType === "mouse") {
                      event.preventDefault();
                      setSelection({ filter, index: item.index });
                    }
                  },
                  onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
                    gesture.onPointerDown(event.nativeEvent);
                    if (event.pointerType !== "mouse") setPressedIndex(item.index);
                  },
                  onPointerUp: (event: PointerEvent<HTMLDivElement>) => {
                    setPressedIndex(null);
                    gesture.onPointerUp(event.nativeEvent);
                  },
                  onPointerCancel: (event: PointerEvent<HTMLDivElement>) => {
                    setPressedIndex(null);
                    gesture.onPointerCancel(event.nativeEvent);
                  },
                  onClick: (event: MouseEvent<HTMLDivElement>) => {
                    // The gesture owns activation for both menu presentations.
                    event.preventDefault();
                    gesture.onClick(event.nativeEvent);
                  },
                };
                const content = (
                  <>
                    <Icon aria-hidden="true" />
                    {item.label}
                    {premium && (
                      <>
                        <span className="sr-only"> {editorText("— проверить доступ")}</span>
                      </>
                    )}
                  </>
                );
                return mobile ? (
                  <div
                    key={item.key}
                    {...common}
                    onSelect={undefined}
                    role={item.kind === "transform" ? "menuitemradio" : "menuitem"}
                    aria-checked={item.kind === "transform" ? false : undefined}
                    tabIndex={-1}
                  >
                    {content}
                  </div>
                ) : item.kind === "transform" ? (
                  <DropdownMenuRadioItem key={item.key} value={item.key} {...common}>
                    {content}
                  </DropdownMenuRadioItem>
                ) : (
                  <DropdownMenuItem key={item.key} {...common}>
                    {content}
                  </DropdownMenuItem>
                );
              })}
            </Group>
          </Fragment>
        ))}
      </RadioGroup>
    </>
  );
  if (mobile)
    return show ? (
      <MobileBlockMenu
        viewport={viewport}
        ownerDocument={ownerWindow.document}
        host={host}
        contentRef={contentRef}
        hide={hide}
        invocation={invocation}
      >
        {contents}
      </MobileBlockMenu>
    ) : null;

  return (
    <DropdownMenu
      modal={false}
      open={show}
      onOpenChange={(open) => {
        if (!open) hide();
      }}
    >
      <DropdownMenuTrigger asChild>
        <button type="button" className="editor-block-menu-anchor-trigger" tabIndex={-1} aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        ref={contentRef}
        className="kakdela-editor editor-block-type-menu editor-block-add-menu milkdown-slash-menu"
        align="start"
        side="bottom"
        sideOffset={8}
        collisionPadding={8}
        collisionBoundary={boundary}
        updatePositionStrategy="always"
        aria-label={editorText("Добавить блок")}
        aria-labelledby={undefined}
        data-show={show ? "true" : "false"}
        data-invocation={invocation}
        style={{
          maxWidth: Math.max(0, viewport.width - 16),
          maxHeight:
            "min(var(--radix-dropdown-menu-content-available-height), " + Math.max(0, viewport.height - 16) + "px)",
        }}
        preserveFocus
        onCloseAutoFocus={(event) => event.preventDefault()}
        onFocusOutside={(event) => {
          // Typing/filtering stays in ProseMirror while the dropdown is portalled.
          if (ctx.get(editorViewCtx).dom.contains(event.target as Node)) event.preventDefault();
        }}
        onMouseDown={(event) => event.preventDefault()}
        onPointerDown={(event) => {
          if (event.pointerType === "mouse") event.preventDefault();
        }}
      >
        {contents}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function MobileLabel({ children }: { children?: ReactNode }) {
  return (
    <div className="editor-block-mobile-label" data-slot="dropdown-menu-label">
      {children}
    </div>
  );
}
function MobileSeparator() {
  return <div role="separator" className="editor-block-mobile-separator" data-slot="dropdown-menu-separator" />;
}
function MobileGroup({ children, "aria-label": label }: { children?: ReactNode; "aria-label"?: string }) {
  return (
    <div role="group" aria-label={label}>
      {children}
    </div>
  );
}
function MobileRadioGroup({ children }: { children?: ReactNode; value?: string }) {
  return <>{children}</>;
}
