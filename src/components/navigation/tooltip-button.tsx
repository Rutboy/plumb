"use client";

import { useEffect, useRef, useState, type ComponentProps, type ReactElement } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { NavigationButton } from "./navigation-button";

type Props = ComponentProps<typeof NavigationButton> & {
  tooltipSide?: ComponentProps<typeof TooltipContent>["side"];
};

// Keep the project's Tooltip presentation while distinguishing keyboard navigation
// from the focus a browser restores when its tab becomes active again.
export function NavigationTooltipButton({ tooltipSide = "right", ...props }: Props) {
  return (
    <NavigationTooltip label={props["aria-label"] ?? ""} side={tooltipSide}>
      <NavigationButton {...props} />
    </NavigationTooltip>
  );
}

export function NavigationTooltip({
  label,
  side = "right",
  children,
  overflowSelector,
}: {
  label: string;
  side?: ComponentProps<typeof TooltipContent>["side"];
  children: ReactElement;
  overflowSelector?: string;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const hovered = useRef(false);
  const keyboardNavigation = useRef(false);

  useEffect(() => {
    function close() {
      hovered.current = false;
      keyboardNavigation.current = false;
      setOpen(false);
    }
    function keyDown(event: KeyboardEvent) {
      if (["Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
        keyboardNavigation.current = true;
      } else if (["Escape", "Enter", " "].includes(event.key)) {
        close();
      }
    }
    window.addEventListener("keydown", keyDown, true);
    window.addEventListener("pointerdown", close, true);
    window.addEventListener("blur", close);
    document.addEventListener("visibilitychange", close);
    return () => {
      window.removeEventListener("keydown", keyDown, true);
      window.removeEventListener("pointerdown", close, true);
      window.removeEventListener("blur", close);
      document.removeEventListener("visibilitychange", close);
    };
  }, []);

  return (
    <Tooltip
      open={open}
      disableHoverableContent
      overflowSelector={overflowSelector}
      onOpenChange={(next) => {
        const eligible = hovered.current || (keyboardNavigation.current && trigger.current?.matches(":focus-visible"));
        const expanded = trigger.current?.closest('[aria-haspopup][aria-expanded="true"]');
        setOpen(Boolean(next && document.hasFocus() && eligible && !expanded));
      }}
    >
      <TooltipTrigger
        ref={trigger}
        asChild
        onPointerMove={(event) => {
          if (event.pointerType !== "mouse" || event.buttons) return;
          hovered.current = true;
        }}
        onPointerLeave={() => {
          hovered.current = false;
          setOpen(false);
        }}
        onFocus={(event) => {
          if (!keyboardNavigation.current || !event.currentTarget.matches(":focus-visible")) event.preventDefault();
        }}
        onBlur={() => {
          hovered.current = false;
          setOpen(false);
        }}
      >
        {children}
      </TooltipTrigger>
      <TooltipContent side={side} style={{ pointerEvents: "none" }}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}
