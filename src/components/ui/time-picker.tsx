"use client";

import { editorText } from "@/i18n";
import { useLayoutEffect, useRef, useState } from "react";
import { Clock } from "lucide-react";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import styles from "./time-picker.module.css";

const hours = Array.from({ length: 24 }, (_, index) => String(index).padStart(2, "0"));
const minutes = Array.from({ length: 60 }, (_, index) => String(index).padStart(2, "0"));

function TimeColumn({
  label,
  values,
  value,
  onChange,
}: {
  label: string;
  values: string[];
  value: string;
  onChange(value: string): void;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = viewport.current;
    const selected = list?.querySelector<HTMLElement>('[data-state="on"]');
    if (list && selected) list.scrollTop = selected.offsetTop - (list.clientHeight - selected.offsetHeight) / 2;
    // Center once on opening. Selecting a row must not move it under the pointer.
  }, []);

  return (
    <div className="grid min-w-0 gap-2">
      <span className="text-center text-xs font-medium text-muted-foreground">{label}</span>
      <div ref={viewport} className={styles.viewport}>
        <ToggleGroup
          type="single"
          role="radiogroup"
          orientation="vertical"
          spacing={1}
          value={value}
          aria-label={label}
          className="w-full"
          onValueChange={(next) => {
            if (next) onChange(next);
          }}
        >
          {values.map((option) => (
            <ToggleGroupItem
              key={option}
              value={option}
              className="w-full touch-manipulation select-none tabular-nums data-[state=on]:bg-primary/5 data-[state=on]:text-primary"
              onClick={() => {
                if (option === value) onChange(option);
              }}
            >
              {option}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
    </div>
  );
}

export function TimePicker({
  id,
  label,
  value,
  onChange,
  disabled = false,
  "aria-invalid": invalid = false,
  "aria-describedby": describedBy,
}: {
  id: string;
  label: string;
  value: string;
  onChange(value: string): void;
  disabled?: boolean;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
}) {
  const [open, setOpen] = useState(false);
  const [rawHour, rawMinute] = value.split(":");
  const hour = hours.includes(rawHour) ? rawHour : "00";
  const minute = minutes.includes(rawMinute) ? rawMinute : "00";

  // A portaled picker needs its own scroll lock above the enclosing Dialog's
  // lock, so wheel/touch events reach these columns while the form stays still.
  return (
    <Popover modal open={open && !disabled} onOpenChange={setOpen}>
      <InputGroup>
        <InputGroupInput
          id={id}
          type="text"
          value={value}
          disabled={disabled}
          aria-invalid={invalid}
          aria-describedby={describedBy}
          placeholder={editorText("ЧЧ:ММ")}
          maxLength={5}
          autoComplete="off"
          className="tabular-nums"
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setOpen(true);
            }
          }}
        />
        <InputGroupAddon align="inline-end">
          <PopoverTrigger asChild>
            <InputGroupButton size="icon" disabled={disabled} aria-label={`${label}${editorText(": выбрать время")}`}>
              <Clock aria-hidden="true" />
            </InputGroupButton>
          </PopoverTrigger>
        </InputGroupAddon>
      </InputGroup>
      <PopoverContent
        align="end"
        className="w-56"
        aria-label={`${label}${editorText(": выбор времени")}`}
        onOpenAutoFocus={(event) => {
          const selected = document.getElementById(`${id}-picker`)?.querySelector<HTMLElement>('[data-state="on"]');
          if (selected) {
            event.preventDefault();
            selected.focus({ preventScroll: true });
          }
        }}
      >
        <div id={`${id}-picker`} className="grid grid-cols-2 gap-4">
          <TimeColumn
            label={editorText("Часы")}
            values={hours}
            value={hour}
            onChange={(next) => onChange(`${next}:${minute}`)}
          />
          <TimeColumn
            label={editorText("Минуты")}
            values={minutes}
            value={minute}
            onChange={(next) => {
              onChange(`${hour}:${next}`);
              setOpen(false);
            }}
          />
        </div>
      </PopoverContent>
    </Popover>
  );
}
