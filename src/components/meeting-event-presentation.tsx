"use client";

import { Link } from "@/navigation";
import { useRef, useState } from "react";
import { FileText, MoreHorizontal, Pencil, Repeat2, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { MeetingDialogMode } from "@/components/meeting-dialog";
import {
  addCalendarDaysToDateKey,
  dateKeyInTimeZone,
  dateKeyToLocalDate,
  localDateToDateKey,
  parseDateKey,
  type DateKey,
} from "@/lib/date";
import { meetingUtcOffset } from "@/lib/meetings/ui-time";
import { getLanguage, editorText, tFor } from "@/i18n";
import type { EventRecord as CalendarEventDTO, EventRecord as MeetingDTO } from "@/model";
export function meetingEventTime(event: CalendarEventDTO, date: DateKey, timeZone?: string): string {
  if (event.allDay) return editorText("Весь день");
  const zone = timeZone ? { timeZone } : {};
  const time = new Intl.DateTimeFormat(getLanguage(), { hour: "2-digit", minute: "2-digit", ...zone });
  const label = (value: string) => {
    const instant = new Date(value);
    const day = timeZone ? new Intl.DateTimeFormat("sv-SE", { timeZone }).format(instant) : localDateToDateKey(instant);
    return day === date
      ? time.format(instant)
      : new Intl.DateTimeFormat(getLanguage(), {
          day: "numeric",
          month: "short",
          hour: "2-digit",
          minute: "2-digit",
          ...zone,
        }).format(instant);
  };
  return `${label(event.start)}–${label(event.end)}`;
}

export function meetingDetailTime(event: CalendarEventDTO, timeZone: string) {
  const civilDate = new Intl.DateTimeFormat(getLanguage(), { day: "numeric", month: "long" });
  if (event.allDay) {
    const first = dateKeyToLocalDate(parseDateKey(event.start));
    const last = dateKeyToLocalDate(addCalendarDaysToDateKey(parseDateKey(event.end), -1));
    return { dateTime: `${civilDate.formatRange(first, last).replace(/\s*–\s*/g, "–")} ${editorText("· Весь день")}` };
  }
  const start = new Date(event.start),
    end = new Date(event.end);
  const startDay = dateKeyInTimeZone(start, timeZone),
    endDay = dateKeyInTimeZone(end, timeZone);
  const time = new Intl.DateTimeFormat(getLanguage(), { hour: "2-digit", minute: "2-digit", timeZone });
  const day = (date: DateKey) => civilDate.format(dateKeyToLocalDate(date));
  const dateTime =
    startDay === endDay
      ? `${day(startDay)}, ${meetingEventTime(event, startDay, timeZone)}`
      : `${day(startDay)}, ${time.format(start)} — ${day(endDay)}, ${time.format(end)}`;
  const minutes = Math.round((+end - +start) / 60_000);
  const duration = new Intl.NumberFormat(getLanguage(), { style: "unit", unit: "minute", unitDisplay: "long" }).format(
    minutes,
  );
  const offset = meetingUtcOffset(timeZone, startDay, start),
    endOffset = meetingUtcOffset(timeZone, endDay, end);
  return { dateTime, secondary: `${duration} · ${offset}${offset === endOffset ? "" : ` → ${endOffset}`}` };
}

const defaultModes: MeetingDialogMode[] = ["move", "recurrence", "delete"];
export function MeetingActionsMenu({
  event,
  editable,
  busy = false,
  noteActionDisabled = false,
  allowAudio = true,
  modes = defaultModes,
  showMaterials = true,
  onAddNote,
  onMode,
  onOpenNote,
}: {
  event: MeetingDTO;
  editable: boolean;
  busy?: boolean;
  noteActionDisabled?: boolean;
  allowAudio?: boolean;
  modes?: readonly MeetingDialogMode[];
  showMaterials?: boolean;
  onAddNote?(audio: boolean): void;
  onMode(mode: MeetingDialogMode): void;
  onOpenNote?(): void;
}) {
  const [open, setOpen] = useState(false);
  const mouseMenuState = useRef<boolean | null>(null);
  if (!showMaterials && !modes.length) return null;
  return (
    <DropdownMenu modal={showMaterials} open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger
        asChild
        onPointerDown={(event) => {
          const defer = showMaterials && event.pointerType === "mouse" && event.button === 0 && !event.ctrlKey;
          mouseMenuState.current = defer ? !open : null;
          // In a constrained viewport the popup can move under a held pointer.
          // Open on click so the trigger's release cannot activate a menu item.
          if (defer) event.preventDefault();
        }}
        onClick={(event) => {
          const next = mouseMenuState.current;
          mouseMenuState.current = null;
          if (next !== null && event.detail > 0) setOpen(next);
        }}
      >
        <Button
          variant="ghost"
          size="icon"
          disabled={busy}
          aria-label={
            showMaterials
              ? tFor(getLanguage())("Actions for meeting “{title}”").replace("{title}", () => event.title)
              : editorText("Действия встречи")
          }
        >
          <MoreHorizontal aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        collisionPadding={12}
        className="w-60 max-w-[calc(100vw-24px)] [&_[role=menuitem]]:whitespace-nowrap"
      >
        {showMaterials &&
          (event.noteId ? (
            onOpenNote ? (
              <DropdownMenuItem onSelect={onOpenNote}>
                <FileText aria-hidden="true" />
                {editorText("Открыть заметку")}
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem asChild>
                <Link href={`/notes/${encodeURIComponent(event.noteId)}`}>
                  <FileText aria-hidden="true" />
                  {editorText("Открыть заметку")}
                </Link>
              </DropdownMenuItem>
            )
          ) : (
            <>
              <DropdownMenuItem disabled={!onAddNote || noteActionDisabled} onSelect={() => onAddNote?.(false)}>
                <FileText aria-hidden="true" />
                {editorText("Добавить заметку")}
              </DropdownMenuItem>
              {allowAudio && (
                <DropdownMenuItem disabled={!onAddNote || noteActionDisabled} onSelect={() => onAddNote?.(true)}>
                  <Upload aria-hidden="true" />
                  {editorText("Загрузить аудио")}
                </DropdownMenuItem>
              )}
            </>
          ))}
        {showMaterials && editable && <DropdownMenuSeparator />}
        {(
          [
            ["move", editorText("Редактировать"), Pencil],
            ["recurrence", editorText(event.icsSeries ? "Остановить повторение" : "Повторять"), Repeat2],
            ["delete", editorText("Удалить встречу"), Trash2],
          ] as const
        )
          .filter(([mode]) => editable && modes.includes(mode))
          .map(([mode, label, Icon]) => (
            <DropdownMenuItem
              key={mode}
              variant={mode === "delete" ? "destructive" : "default"}
              disabled={!editable}
              onSelect={() => onMode(mode)}
            >
              <Icon aria-hidden="true" />
              {label}
            </DropdownMenuItem>
          ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
