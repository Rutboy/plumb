"use client";
import { editorText } from "@/i18n";
import { useLayoutEffect, useRef, useState } from "react";
import { Item, ItemActions, ItemContent, ItemTitle } from "@/components/ui/item";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import { parseJournalThemePreference } from "@/lib/client/journal-theme";
import { Monitor, Moon, Sun } from "lucide-react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export function GeneralSectionView({
  themePreference,
  setThemePreference,
  autoDateLinks,
  setAutoDateLinks,
}: {
  themePreference: ReturnType<typeof parseJournalThemePreference>;
  setThemePreference(value: ReturnType<typeof parseJournalThemePreference>): void;
  autoDateLinks: boolean;
  setAutoDateLinks(value: boolean): void;
}) {
  const themes = useRef<HTMLDivElement>(null);
  const [showLabels, setShowLabels] = useState(true);
  useLayoutEffect(() => {
    const group = themes.current;
    if (!group) return;
    const measure = () => {
      if (!group.clientWidth) return;
      setShowLabels(
        [...group.querySelectorAll<HTMLElement>("[data-theme-label]")].every((text) => {
          const choice = text.closest("label")!;
          const style = getComputedStyle(choice);
          const icon = choice.querySelector("svg")!;
          const available =
            choice.clientWidth -
            parseFloat(style.paddingLeft) -
            parseFloat(style.paddingRight) -
            icon.getBoundingClientRect().width -
            parseFloat(style.columnGap);
          return text.scrollWidth <= available;
        }),
      );
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(group);
    document.fonts?.addEventListener("loadingdone", measure);
    return () => {
      observer?.disconnect();
      document.fonts?.removeEventListener("loadingdone", measure);
    };
  }, []);
  return (
    <>
      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium text-foreground" id="settings-theme-label">
          {editorText("Тема")}
        </span>
        <RadioGroup
          ref={themes}
          className="grid grid-cols-3 gap-1 rounded-lg border bg-muted/50 p-1"
          aria-labelledby="settings-theme-label"
          value={themePreference}
          onValueChange={(value) => setThemePreference(parseJournalThemePreference(value))}
        >
          <TooltipProvider>
            {(
              [
                ["system", editorText("Как в системе"), Monitor],
                ["light", editorText("Светлая"), Sun],
                ["dark", editorText("Тёмная"), Moon],
              ] as const
            ).map(([value, label, Icon]) => (
              <Tooltip key={value}>
                <TooltipTrigger asChild>
                  <label
                    className="flex min-h-control min-w-0 cursor-pointer items-center justify-center gap-2 rounded-md px-2 text-center text-xs font-medium text-muted-foreground transition-colors hover:bg-background/60 hover:text-foreground has-[[data-slot=radio-group-item]:focus-visible]:focus-indicator data-[selected=true]:bg-background data-[selected=true]:text-foreground data-[selected=true]:shadow-sm sm:text-sm"
                    data-selected={themePreference === value}
                  >
                    <RadioGroupItem value={value} className="sr-only" />
                    <Icon className="size-4 shrink-0" aria-hidden="true" />
                    <span
                      data-theme-label
                      className={cn("min-w-0 whitespace-nowrap leading-tight", !showLabels && "sr-only")}
                    >
                      {label}
                    </span>
                  </label>
                </TooltipTrigger>
                {!showLabels && <TooltipContent>{label}</TooltipContent>}
              </Tooltip>
            ))}
          </TooltipProvider>
        </RadioGroup>
      </div>
      <Item asChild className="min-h-control px-0 py-3">
        <label htmlFor="auto-date-links">
          <ItemContent>
            <ItemTitle className="line-clamp-none">{editorText("Автоматически распознавать даты")}</ItemTitle>
          </ItemContent>
          <ItemActions>
            <Switch id="auto-date-links" checked={autoDateLinks} onCheckedChange={setAutoDateLinks} />
          </ItemActions>
        </label>
      </Item>
    </>
  );
}
