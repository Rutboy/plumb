import { ChevronDown, ChevronRight, FileText, MoreHorizontal, Pencil, Plus } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "./components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./components/ui/dropdown-menu";
import { tFor } from "./i18n";
import { localDateToDateKey, type DateKey } from "./lib/date";
import type { EventRecord, Language } from "./model";

function meetingEventTime(event: EventRecord, date: DateKey, language: Language): string {
  if (event.allDay) return tFor(language)("All day");
  const time = new Intl.DateTimeFormat(language, { hour: "2-digit", minute: "2-digit" });
  const dateTime = new Intl.DateTimeFormat(language, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
  const label = (value: string) => {
    const instant = new Date(value);
    return localDateToDateKey(instant) === date ? time.format(instant) : dateTime.format(instant);
  };
  return `${label(event.start)}–${label(event.end)}`;
}

const calendarEventRowClass =
  "journal-meeting-row grid min-h-control grid-cols-[minmax(5.5rem,7.75rem)_minmax(0,1fr)] items-start gap-x-3 px-3 py-2 text-sm sm:gap-x-5";

function CalendarEventSummary({ event, date, language }: { event: EventRecord; date: DateKey; language: Language }) {
  return (
    <>
      <span className="journal-meeting-time text-sm text-muted-foreground tabular-nums group-hover/meeting:text-foreground group-focus-visible/meeting:text-foreground">
        {meetingEventTime(event, date, language)}
      </span>
      <span className="journal-meeting-title min-w-0 break-words">
        <span className={event.noteId ? "text-primary" : undefined}>{event.title}</span>
        {event.noteId && <FileText aria-label={tFor(language)("Has a note")} className="ml-2 inline size-4" />}
      </span>
    </>
  );
}

function MeetingActionsMenu({
  event,
  language,
  onEdit,
  onOpenNote,
}: {
  event: EventRecord;
  language: Language;
  onEdit(): void;
  onOpenNote?: () => void;
}) {
  const t = tFor(language);
  const [open, setOpen] = useState(false);
  const mouseMenuState = useRef<boolean | null>(null);
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger
        asChild
        onPointerDown={(event) => {
          const defer = event.pointerType === "mouse" && event.button === 0 && !event.ctrlKey;
          mouseMenuState.current = defer ? !open : null;
          // Keep the release from activating a displaced menu item in a constrained viewport.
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
          aria-label={t("Actions for meeting “{title}”").replace("{title}", () => event.title)}
        >
          <MoreHorizontal aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        collisionPadding={12}
        className="w-60 max-w-[calc(100vw-24px)] [&_[role=menuitem]]:whitespace-nowrap"
      >
        {onOpenNote && (
          <>
            <DropdownMenuItem onSelect={onOpenNote}>
              <FileText aria-hidden />
              {t("Open note")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem aria-haspopup="dialog" onSelect={onEdit}>
          <Pencil aria-hidden />
          {t("Edit meeting")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// Journal presentation ported from KakDela components/calendar-events-panel.tsx.
export function JournalMeetings({
  date,
  events,
  language,
  open,
  onOpenChange,
  onOpenCalendar,
  onCreate,
  onOpenNote,
  onEdit,
}: {
  date: DateKey;
  events: EventRecord[];
  language: Language;
  open: boolean;
  onOpenChange(open: boolean): void;
  onOpenCalendar(): void;
  onCreate(): void;
  onOpenNote(id: string): void;
  onEdit(event: EventRecord): void;
}) {
  const t = tFor(language);
  const now = new Date();
  const isToday = localDateToDateKey(now) === date;
  const next = isToday ? events.find((event) => !event.allDay && Date.parse(event.start) > now.getTime()) : undefined;
  return (
    <section
      aria-label={t("Meetings")}
      className="journal-meetings mb-5 min-w-0 border-b border-border pb-3"
      data-testid="calendar-events-panel"
    >
      <Collapsible open={open} onOpenChange={onOpenChange}>
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center">
          <CollapsibleTrigger asChild>
            <Button
              variant="ghost"
              className="h-auto w-full min-w-0 justify-between py-1 text-left whitespace-normal disabled:opacity-100"
              aria-label={t(open ? "Collapse meetings" : "Expand meetings")}
            >
              <span className="flex min-w-0 flex-wrap items-baseline gap-x-1 font-medium">
                {t("Meetings")} · {new Intl.NumberFormat(language).format(events.length)}
                {!open && next && (
                  <span className="text-sm font-normal text-muted-foreground group-hover/button:text-foreground group-focus-visible/button:text-foreground">
                    ·{" "}
                    {t("Next at {time}").replace(
                      "{time}",
                      new Intl.DateTimeFormat(language, { hour: "2-digit", minute: "2-digit" }).format(
                        new Date(next.start),
                      ),
                    )}
                  </span>
                )}
              </span>
              {open ? (
                <ChevronDown aria-hidden className="size-4 shrink-0" />
              ) : (
                <ChevronRight aria-hidden className="size-4 shrink-0" />
              )}
            </Button>
          </CollapsibleTrigger>
        </div>
        <CollapsibleContent>
          {events.length ? (
            <ul className="journal-meeting-list grid gap-1 pb-1">
              {events.map((event) => {
                const content = <CalendarEventSummary event={event} date={date} language={language} />;
                const openNote = event.noteId ? () => onOpenNote(event.noteId!) : undefined;
                return (
                  <li key={event.id} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start">
                    {openNote ? (
                      <button
                        type="button"
                        className={`${calendarEventRowClass} journal-meeting-link group/meeting rounded-sm text-left underline-offset-4 hover:bg-accent hover:underline focus-visible:focus-indicator`}
                        onClick={openNote}
                      >
                        {content}
                      </button>
                    ) : (
                      <div className={calendarEventRowClass}>{content}</div>
                    )}
                    <MeetingActionsMenu
                      event={event}
                      language={language}
                      onOpenNote={openNote}
                      onEdit={() => onEdit(event)}
                    />
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="px-3 py-2 text-sm text-muted-foreground">
              {t(isToday ? "No meetings today" : "No meetings on this day")}
            </p>
          )}
          <div className="journal-meetings-actions flex min-w-0 flex-wrap items-center gap-2">
            <Button variant="ghost" onClick={onOpenCalendar}>
              {t("Open calendar")}
            </Button>
            <Button variant="ghost" onClick={onCreate}>
              <Plus aria-hidden />
              {t("Create meeting")}
            </Button>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </section>
  );
}
