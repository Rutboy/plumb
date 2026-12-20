"use client";

import { useRef, useState, type ReactNode } from "react";
import { CircleHelp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { createTapTracker } from "@/lib/ui/pointer-tap";
import styles from "./settings.module.css";

/** Settings help keeps the shared Tooltip appearance and adds an explicit touch toggle. */
export function SettingsHelp({
  label,
  children,
  descriptionId,
}: {
  label: string;
  children: ReactNode;
  descriptionId?: string;
}) {
  const [open, setOpen] = useState(false);
  const pressedOpen = useRef(false);
  const keyboardOpen = useRef<boolean | null>(null);
  const touch = useRef(false);
  const tap = useRef(createTapTracker());
  return (
    <TooltipProvider>
      <Tooltip open={open} onOpenChange={setOpen}>
        <span className="relative inline-flex size-4 shrink-0 items-center justify-center">
          <TooltipTrigger
            asChild
            onPointerDownCapture={(event) => {
              pressedOpen.current = open;
              touch.current = event.pointerType !== "mouse";
              if (touch.current) tap.current.start(event);
            }}
            onKeyDownCapture={(event) => {
              if (event.key === "Enter" || event.key === " ") keyboardOpen.current = open;
            }}
          >
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={label}
              className={`${styles.helpButton} absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 text-muted-foreground`}
              onPointerMove={(event) => {
                if (touch.current) tap.current.move(event);
              }}
              onPointerCancel={() => tap.current.cancel()}
              onPointerUp={(event) => {
                if (touch.current && tap.current.finish(event)) setOpen(!pressedOpen.current);
              }}
              onClick={(event) => {
                // Radix normally closes on activation. Help buttons explicitly toggle on tap.
                event.preventDefault();
                if (event.detail === 0) {
                  setOpen(!(keyboardOpen.current ?? open));
                  keyboardOpen.current = null;
                } else if (!touch.current) setOpen(!pressedOpen.current);
              }}
            >
              <CircleHelp className="size-4" aria-hidden="true" />
            </Button>
          </TooltipTrigger>
        </span>
        <TooltipContent side="top" collisionPadding={16} className="max-w-[min(17.5rem,calc(100vw-2rem))]">
          {children}
        </TooltipContent>
        {descriptionId && (
          <span id={descriptionId} className="sr-only">
            {children}
          </span>
        )}
      </Tooltip>
    </TooltipProvider>
  );
}
