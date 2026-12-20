"use client";

import { useState, useSyncExternalStore, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";

const subscribe = (notify: () => void) => {
  window.addEventListener("storage", notify);
  return () => window.removeEventListener("storage", notify);
};
const defaultExpanded = () => true;

export function SidebarSection({
  name,
  preferenceKey,
  children,
  open,
  onOpenChange,
  actions,
}: {
  name: string;
  preferenceKey: string;
  children: ReactNode;
  open?: boolean;
  onOpenChange?(open: boolean): void;
  actions?: ReactNode;
}) {
  const storedExpanded = useSyncExternalStore(
    subscribe,
    () => {
      if (open !== undefined) return open;
      try {
        return localStorage.getItem(preferenceKey) !== "false";
      } catch {
        return true;
      }
    },
    open === undefined ? defaultExpanded : () => open,
  );
  const [localExpanded, setLocalExpanded] = useState<boolean | null>(null);
  const expanded = open ?? localExpanded ?? storedExpanded;
  const heading = (
    <h2 className={actions ? "m-0 min-w-0 flex-1" : "m-0"}>
      <CollapsibleTrigger asChild>
        <Button type="button" variant="ghost" className="sidebar-section-toggle">
          {name}
          {expanded ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
        </Button>
      </CollapsibleTrigger>
    </h2>
  );

  return (
    <Collapsible
      className="sidebar-section"
      open={expanded}
      onOpenChange={(value) => {
        onOpenChange?.(value);
        if (open !== undefined) return;
        setLocalExpanded(value);
        try {
          localStorage.setItem(preferenceKey, String(value));
        } catch {
          /* This local preference remains usable when storage is unavailable. */
        }
      }}
    >
      {actions ? (
        <div className="flex min-w-0 items-center gap-1">
          {heading}
          {actions}
        </div>
      ) : (
        heading
      )}
      <CollapsibleContent forceMount hidden={!expanded} className="sidebar-section-content">
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}
