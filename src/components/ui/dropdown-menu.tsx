"use client";

import * as React from "react";
import { DropdownMenu as DropdownMenuPrimitive, Slot } from "radix-ui";

import { cn } from "@/lib/utils";
import { PlatformCloseProvider, usePlatformCloseEscape } from "@/components/ui/platform-close";
import { CheckIcon, ChevronRightIcon } from "lucide-react";
import { createTapTracker } from "@/lib/ui/pointer-tap";

const DropdownTriggerContext = React.createContext<{
  open: boolean;
  onOpenChange(open: boolean): void;
} | null>(null);

function DropdownMenu({
  open,
  defaultOpen,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Root>) {
  return (
    <PlatformCloseProvider open={open} defaultOpen={defaultOpen} onOpenChange={onOpenChange}>
      {(state) => (
        <DropdownTriggerContext.Provider value={state}>
          <DropdownMenuPrimitive.Root data-slot="dropdown-menu" {...props} {...state} />
        </DropdownTriggerContext.Provider>
      )}
    </PlatformCloseProvider>
  );
}

function DropdownMenuPortal({ ...props }: React.ComponentProps<typeof DropdownMenuPrimitive.Portal>) {
  return <DropdownMenuPrimitive.Portal data-slot="dropdown-menu-portal" {...props} />;
}

function DropdownMenuTrigger({
  asChild,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onTouchCancel,
  onClick,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Trigger>) {
  return (
    <DropdownMenuPrimitive.Trigger asChild disabled={props.disabled}>
      <DropdownTapTarget
        data-slot="dropdown-menu-trigger"
        {...props}
        asChild={asChild}
        consumerHandlers={{ onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onTouchCancel, onClick }}
      />
    </DropdownMenuPrimitive.Trigger>
  );
}

type TriggerProps = React.ComponentProps<typeof DropdownMenuPrimitive.Trigger>;
type ConsumerHandlers = Pick<
  TriggerProps,
  "onPointerDown" | "onPointerMove" | "onPointerUp" | "onPointerCancel" | "onTouchCancel" | "onClick"
>;

/**
 * Radix supplies its pointerdown handler through asChild. Invoke it only for
 * mouse input, without cancelling native touch events or changing touch-action.
 * Touch toggles on a validated pointerup: Chromium can omit the compatibility
 * click on the first tap after scrolling. Later clicks must never toggle again.
 */
function DropdownTapTarget({
  asChild,
  consumerHandlers,
  onPointerDown: radixPointerDown,
  onClick: radixClick,
  ...props
}: TriggerProps & { consumerHandlers: ConsumerHandlers }) {
  const context = React.useContext(DropdownTriggerContext)!;
  const [tracker] = React.useState(createTapTracker);
  const touch = React.useRef(false);
  const completedTap = React.useRef(false);
  const compatibilityFocusPending = React.useRef(false);
  const Comp = asChild ? Slot.Root : "button";

  React.useEffect(() => {
    const reset = () => {
      compatibilityFocusPending.current = false;
    };
    const preventCompatibilityFocus = (event: MouseEvent) => {
      if (!compatibilityFocusPending.current) return;
      compatibilityFocusPending.current = false;
      // Opening a modal menu disables the trigger's pointer events. Chromium
      // can retarget the ensuing compatibility mousedown to <html>, so a
      // trigger-only handler cannot protect the menu's newly acquired focus.
      event.preventDefault();
    };
    document.addEventListener("pointerdown", reset, true);
    document.addEventListener("mousedown", preventCompatibilityFocus, true);
    return () => {
      document.removeEventListener("pointerdown", reset, true);
      document.removeEventListener("mousedown", preventCompatibilityFocus, true);
    };
  }, []);

  return (
    <Comp
      {...props}
      onPointerDown={(event) => {
        completedTap.current = false;
        touch.current = event.pointerType === "touch" || event.pointerType === "pen";
        tracker.cancel();
        consumerHandlers.onPointerDown?.(event);
        if (touch.current) {
          if (!props.disabled && !event.defaultPrevented && event.button === 0 && event.isPrimary !== false) {
            tracker.start(event);
          }
        } else if (!event.defaultPrevented) radixPointerDown?.(event);
      }}
      onPointerMove={(event) => {
        tracker.move(event);
        consumerHandlers.onPointerMove?.(event);
      }}
      onPointerLeave={(event) => {
        // Touch normally has implicit capture. Also reject a pen/uncaptured
        // pointer that leaves the control and later returns to its starting point.
        tracker.cancel();
        props.onPointerLeave?.(event);
      }}
      onLostPointerCapture={(event) => {
        tracker.cancel();
        props.onLostPointerCapture?.(event);
      }}
      onPointerUp={(event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        completedTap.current =
          tracker.finish(event) &&
          event.clientX >= rect.left &&
          event.clientX <= rect.right &&
          event.clientY >= rect.top &&
          event.clientY <= rect.bottom;
        consumerHandlers.onPointerUp?.(event);
        if (event.defaultPrevented) completedTap.current = false;
        if (completedTap.current && !props.disabled) {
          compatibilityFocusPending.current = true;
          context.onOpenChange(!context.open);
        }
      }}
      onPointerCancel={(event) => {
        tracker.cancel();
        completedTap.current = false;
        consumerHandlers.onPointerCancel?.(event);
      }}
      onTouchCancel={(event) => {
        tracker.cancel();
        completedTap.current = false;
        consumerHandlers.onTouchCancel?.(event);
      }}
      onMouseDown={(event) => {
        props.onMouseDown?.(event);
        // Compatibility mouse focus comes after touch release and would steal
        // focus back from the newly opened menu. The gesture has already ended;
        // pointer/touch events and native panning are never cancelled here.
        if (touch.current) event.preventDefault();
      }}
      onClick={(event) => {
        // detail=0 is keyboard/assistive activation; Radix handles physical keys
        // on keydown and prevents their native click. Keep programmatic activation.
        const accessibleClick =
          event.detail === 0 && !["touch", "pen"].includes((event.nativeEvent as PointerEvent).pointerType);
        if (touch.current && !accessibleClick && !completedTap.current) return;
        completedTap.current = false;
        consumerHandlers.onClick?.(event);
        radixClick?.(event);
        if (accessibleClick && !props.disabled && !event.defaultPrevented) context.onOpenChange(!context.open);
      }}
    />
  );
}

function DropdownMenuContent({
  className,
  align = "start",
  sideOffset = 4,
  preserveFocus = false,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Content> & {
  /** Keep a text editor (and its software keyboard) focused while filtering a menu. */
  preserveFocus?: boolean;
}) {
  usePlatformCloseEscape(props.onEscapeKeyDown);
  // Content forwards this FocusScope hook; DropdownMenu's public type omits it.
  // Opt in only for editable combobox-like menus. Normal dropdown focus is unchanged.
  const focusProps = preserveFocus ? { onOpenAutoFocus: (event: Event) => event.preventDefault() } : {};
  return (
    <DropdownMenuPrimitive.Portal>
      <DropdownMenuPrimitive.Content
        data-slot="dropdown-menu-content"
        sideOffset={sideOffset}
        align={align}
        className={cn(
          "z-50 max-h-(--radix-dropdown-menu-content-available-height) w-(--radix-dropdown-menu-trigger-width) min-w-32 origin-(--radix-dropdown-menu-content-transform-origin) max-w-[calc(100vw-1rem)] overflow-x-hidden overflow-y-auto overscroll-contain rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 transition-none duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-[state=closed]:overflow-hidden data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          className,
        )}
        {...props}
        {...focusProps}
      />
    </DropdownMenuPrimitive.Portal>
  );
}

function DropdownMenuGroup({ ...props }: React.ComponentProps<typeof DropdownMenuPrimitive.Group>) {
  return <DropdownMenuPrimitive.Group data-slot="dropdown-menu-group" {...props} />;
}

function DropdownMenuItem({
  className,
  inset,
  variant = "default",
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Item> & {
  inset?: boolean;
  variant?: "default" | "destructive";
}) {
  return (
    <DropdownMenuPrimitive.Item
      data-slot="dropdown-menu-item"
      data-inset={inset}
      data-variant={variant}
      className={cn(
        "group/dropdown-menu-item relative flex cursor-default items-center min-h-control gap-2 rounded-md px-3 py-1 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground data-inset:pl-9 data-[variant=destructive]:text-destructive-action-foreground data-[variant=destructive]:focus:bg-destructive/10 data-[variant=destructive]:focus:text-destructive-action-foreground dark:data-[variant=destructive]:focus:bg-destructive/20 data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 data-[variant=destructive]:*:[svg]:text-destructive-action-foreground",
        className,
      )}
      {...props}
    />
  );
}

function DropdownMenuCheckboxItem({
  className,
  children,
  checked,
  inset,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.CheckboxItem> & {
  inset?: boolean;
}) {
  return (
    <DropdownMenuPrimitive.CheckboxItem
      data-slot="dropdown-menu-checkbox-item"
      data-inset={inset}
      className={cn(
        "relative flex cursor-default items-center min-h-control gap-2 rounded-md py-1 pr-9 pl-3 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground focus:**:text-accent-foreground data-inset:pl-9 data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      checked={checked}
      {...props}
    >
      <span
        className="pointer-events-none absolute right-3 flex items-center justify-center"
        data-slot="dropdown-menu-checkbox-item-indicator"
      >
        <DropdownMenuPrimitive.ItemIndicator>
          <CheckIcon />
        </DropdownMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </DropdownMenuPrimitive.CheckboxItem>
  );
}

function DropdownMenuRadioGroup({ ...props }: React.ComponentProps<typeof DropdownMenuPrimitive.RadioGroup>) {
  return <DropdownMenuPrimitive.RadioGroup data-slot="dropdown-menu-radio-group" {...props} />;
}

function DropdownMenuRadioItem({
  className,
  children,
  inset,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.RadioItem> & {
  inset?: boolean;
}) {
  return (
    <DropdownMenuPrimitive.RadioItem
      data-slot="dropdown-menu-radio-item"
      data-inset={inset}
      className={cn(
        "relative flex cursor-default items-center min-h-control gap-2 rounded-md py-1 pr-9 pl-3 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground focus:**:text-accent-foreground data-inset:pl-9 data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    >
      <span
        className="pointer-events-none absolute right-3 flex items-center justify-center"
        data-slot="dropdown-menu-radio-item-indicator"
      >
        <DropdownMenuPrimitive.ItemIndicator>
          <CheckIcon />
        </DropdownMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </DropdownMenuPrimitive.RadioItem>
  );
}

function DropdownMenuLabel({
  className,
  inset,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Label> & {
  inset?: boolean;
}) {
  return (
    <DropdownMenuPrimitive.Label
      data-slot="dropdown-menu-label"
      data-inset={inset}
      className={cn("px-3 py-1 text-xs font-medium text-muted-foreground data-inset:pl-9", className)}
      {...props}
    />
  );
}

function DropdownMenuSeparator({ className, ...props }: React.ComponentProps<typeof DropdownMenuPrimitive.Separator>) {
  return (
    <DropdownMenuPrimitive.Separator
      data-slot="dropdown-menu-separator"
      className={cn("-mx-1 my-1 h-px bg-border", className)}
      {...props}
    />
  );
}

function DropdownMenuShortcut({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="dropdown-menu-shortcut"
      className={cn(
        "ml-auto text-xs tracking-widest text-muted-foreground group-focus/dropdown-menu-item:text-accent-foreground",
        className,
      )}
      {...props}
    />
  );
}

function DropdownMenuSub({ ...props }: React.ComponentProps<typeof DropdownMenuPrimitive.Sub>) {
  return <DropdownMenuPrimitive.Sub data-slot="dropdown-menu-sub" {...props} />;
}

function DropdownMenuSubTrigger({
  className,
  inset,
  children,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubTrigger> & {
  inset?: boolean;
}) {
  return (
    <DropdownMenuPrimitive.SubTrigger
      data-slot="dropdown-menu-sub-trigger"
      data-inset={inset}
      className={cn(
        "flex cursor-default items-center min-h-control gap-2 rounded-md px-3 py-1 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground data-inset:pl-9 data-open:bg-accent data-open:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    >
      {children}
      <ChevronRightIcon className="ml-auto" />
    </DropdownMenuPrimitive.SubTrigger>
  );
}

function DropdownMenuSubContent({
  className,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubContent>) {
  return (
    <DropdownMenuPrimitive.SubContent
      data-slot="dropdown-menu-sub-content"
      className={cn(
        "z-50 min-w-[96px] origin-(--radix-dropdown-menu-content-transform-origin) max-h-(--radix-dropdown-menu-content-available-height) max-w-[calc(100vw-1rem)] overflow-x-hidden overflow-y-auto overscroll-contain rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 transition-none duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
        className,
      )}
      {...props}
    />
  );
}

export {
  DropdownMenu,
  DropdownMenuPortal,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
};
