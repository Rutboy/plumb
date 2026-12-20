"use client";
import { editorText, getLanguage } from "@/i18n";
import { useMemo, useState } from "react";
import { NavigationTooltip } from "@/components/navigation/tooltip-button";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { DateKey } from "@/lib/date";
import { meetingUtcOffset } from "@/lib/meetings/ui-time";
import styles from "./meetings.module.css";

const cityNames: Record<string, string> = {
  get "Europe/Moscow"() {
    return editorText("Москва");
  },
  get "Asia/Yekaterinburg"() {
    return editorText("Екатеринбург");
  },
  get "Asia/Novosibirsk"() {
    return editorText("Новосибирск");
  },
  get "Asia/Kolkata"() {
    return editorText("Нью-Дели");
  },
  get "Asia/Calcutta"() {
    return editorText("Нью-Дели");
  },
};

export function CalendarTimeZone({
  value,
  date,
  onChange,
}: {
  value: string;
  date: DateKey;
  onChange(value: string): void;
}) {
  const [open, setOpen] = useState(false);
  const offset = meetingUtcOffset(value, date);
  const zones = useMemo(
    () =>
      !open
        ? []
        : [...new Set([value, "UTC", ...Intl.supportedValuesOf("timeZone")])].map((zone) => {
            const offset = meetingUtcOffset(zone, date);
            const city = cityNames[zone] ?? zone.split("/").at(-1)!.replaceAll("_", " ");
            const name =
              new Intl.DateTimeFormat(getLanguage(), { timeZone: zone, timeZoneName: "longGeneric" })
                .formatToParts(new Date(`${date}T12:00:00Z`))
                .find((part) => part.type === "timeZoneName")?.value ?? "";
            return { zone, offset, city, keywords: [zone, city, name, offset, offset.replace("−", "-")] };
          }),
    [open, value, date],
  );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <NavigationTooltip label={value} side="bottom">
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            className={styles.zoneTrigger}
            aria-label={`${editorText("Часовой пояс:")} ${offset}`}
          >
            {offset}
          </Button>
        </PopoverTrigger>
      </NavigationTooltip>
      <PopoverContent align="start" className="w-72 p-0">
        <Command label={editorText("Найти часовой пояс")}>
          <CommandInput aria-label={editorText("Найти часовой пояс")} placeholder={editorText("Найти часовой пояс…")} />
          <CommandList>
            <CommandEmpty>{editorText("Часовой пояс не найден.")}</CommandEmpty>
            {zones.map(({ zone, offset, city, keywords }) => (
              <CommandItem
                key={zone}
                value={zone}
                keywords={keywords}
                onSelect={() => {
                  onChange(zone);
                  setOpen(false);
                }}
              >
                <span className={styles.zoneOffset}>{offset}</span>
                <span>{city}</span>
                {zone === value && <span className="sr-only">{editorText("Выбранный часовой пояс")}</span>}
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
