"use client";

import * as React from "react";
import { Tooltip as TooltipPrimitive } from "radix-ui";

import { cn } from "@/lib/utils";

const TooltipActivationContext = React.createContext<{
  dismiss(): void;
  allow(): void;
  target(element: HTMLElement): void;
} | null>(null);

function TooltipProvider({
  delayDuration = 500,
  skipDelayDuration = 0,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipPrimitive.Provider
      data-slot="tooltip-provider"
      delayDuration={delayDuration}
      skipDelayDuration={skipDelayDuration}
      {...props}
    />
  );
}

function Tooltip({
  open: controlledOpen,
  defaultOpen = false,
  onOpenChange,
  overflowSelector,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Root> & { overflowSelector?: string }) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen);
  const dismissed = React.useRef(false);
  const trigger = React.useRef<HTMLElement | null>(null);
  const open = controlledOpen ?? uncontrolledOpen;
  const changeOpen = React.useCallback(
    (next: boolean) => {
      if (next && dismissed.current) return;
      if (next && overflowSelector) {
        const text = trigger.current?.querySelector<HTMLElement>(overflowSelector);
        if (!text || text.scrollWidth <= text.clientWidth) return;
      }
      if (controlledOpen === undefined) setUncontrolledOpen(next);
      if (next !== open) onOpenChange?.(next);
    },
    [controlledOpen, onOpenChange, open, overflowSelector],
  );
  React.useEffect(() => {
    if (!open || !overflowSelector) return;
    const text = trigger.current?.querySelector<HTMLElement>(overflowSelector);
    if (!text) return;
    const measure = () => {
      if (text.scrollWidth <= text.clientWidth) changeOpen(false);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(text);
    const fonts = text.ownerDocument.fonts;
    fonts?.addEventListener("loadingdone", measure);
    return () => {
      observer.disconnect();
      fonts?.removeEventListener("loadingdone", measure);
    };
  }, [open, overflowSelector, props.children, changeOpen]);
  // A navigation handler may preventDefault on click, which skips Radix's
  // bubble-phase close. Keep an earlier hover timer from opening after activation.
  return (
    <TooltipActivationContext.Provider
      value={{
        dismiss: () => {
          dismissed.current = true;
          changeOpen(false);
        },
        allow: () => {
          dismissed.current = false;
        },
        target: (element) => {
          trigger.current = element;
        },
      }}
    >
      <TooltipPrimitive.Root data-slot="tooltip" open={open} onOpenChange={changeOpen} {...props} />
    </TooltipActivationContext.Provider>
  );
}

function TooltipTrigger({
  onPointerDownCapture,
  onPointerEnter,
  onFocusCapture,
  onKeyDownCapture,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  const activation = React.useContext(TooltipActivationContext);
  return (
    <TooltipPrimitive.Trigger
      data-slot="tooltip-trigger"
      onPointerDownCapture={(event) => {
        activation?.dismiss();
        onPointerDownCapture?.(event);
      }}
      onPointerEnter={(event) => {
        activation?.target(event.currentTarget);
        if (!event.buttons && event.pointerType !== "touch") activation?.allow();
        onPointerEnter?.(event);
      }}
      onFocusCapture={(event) => {
        activation?.target(event.currentTarget);
        if (event.currentTarget.matches(":focus-visible")) activation?.allow();
        onFocusCapture?.(event);
      }}
      onKeyDownCapture={(event) => {
        if (["Enter", " ", "Escape"].includes(event.key)) activation?.dismiss();
        else activation?.allow();
        onKeyDownCapture?.(event);
      }}
      {...props}
    />
  );
}

function TooltipContent({
  className,
  sideOffset = 4,
  children,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        className={cn(
          "z-50 inline-flex w-fit max-w-[min(20rem,calc(100vw-1rem))] [overflow-wrap:anywhere] origin-(--radix-tooltip-content-transform-origin) items-center gap-2 rounded-md bg-foreground px-3 py-2 text-xs leading-4 text-background has-data-[slot=kbd]:pr-2 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 **:data-[slot=kbd]:relative **:data-[slot=kbd]:isolate **:data-[slot=kbd]:z-50 **:data-[slot=kbd]:rounded-sm data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0 data-[state=delayed-open]:zoom-in-95 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          className,
        )}
        {...props}
      >
        {children}
        <TooltipPrimitive.Arrow className="z-50 size-2.5 translate-y-[calc(-50%_-_2px)] rotate-45 rounded-[2px] bg-foreground fill-foreground" />
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  );
}

export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger };
