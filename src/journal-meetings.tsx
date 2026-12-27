import { useJournalController } from "./components/journal/shared/journal-controller";
import { useMeetingMaterials } from "./components/meetings/use-meeting-materials";
import { MeetingRangeStatus, useMeetingsSession } from "./components/meetings/meetings-session";
import { ChevronDown, ChevronRight, FileText, Plus, Repeat2 } from "lucide-react";
import { Button } from "./components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./components/ui/collapsible";
import { tFor } from "./i18n";
import { localDateToDateKey, type DateKey } from "./lib/date";
import type { EventRecord, Language } from "./model";

import { MeetingActionsMenu, meetingEventTime } from "./components/meeting-event-presentation";
import type { MeetingDialogMode } from "./components/meeting-dialog";
const calendarEventRowClass =
  "journal-meeting-row grid min-h-control grid-cols-[minmax(5.5rem,7.75rem)_minmax(0,1fr)] items-start gap-x-3 px-3 py-2 text-sm sm:gap-x-5";

function CalendarEventSummary({
  event,
  date,
  language,
  recurring,
}: {
  event: EventRecord;
  date: DateKey;
  language: Language;
  recurring: boolean;
}) {
  return (
    <>
      <span className="journal-meeting-time text-sm text-muted-foreground tabular-nums group-hover/meeting:text-foreground group-focus-visible/meeting:text-foreground">
        {meetingEventTime(event, date)}
      </span>
      <span className="journal-meeting-title min-w-0 break-words">
        <span className={event.noteId ? "text-primary" : undefined}>{event.title}</span>
        {event.noteId && <FileText aria-label={tFor(language)("Has a note")} className="ml-2 inline size-4" />}
        {recurring && (
          <Repeat2 aria-label={tFor(language)("Repeats")} className="ml-2 inline size-4 text-muted-foreground" />
        )}
      </span>
    </>
  );
}

// Journal presentation ported from KakDela components/calendar-events-panel.tsx.
export function JournalMeetings({
  date,
  events,
  recurringIds,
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
  recurringIds: ReadonlySet<string>;
  language: Language;
  open: boolean;
  onOpenChange(open: boolean): void;
  onOpenCalendar(): void;
  onCreate(): void;
  onOpenNote(id: string): void;
  onEdit(event: EventRecord, mode: MeetingDialogMode): void;
}) {
  const { rangeState } = useMeetingsSession();
  const { activeSpace } = useJournalController();
  const { create, busyMeeting, refreshOnly, error } = useMeetingMaterials(activeSpace.id);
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
                {t("Meetings")} ·{" "}
                {rangeState === "ready"
                  ? new Intl.NumberFormat(language).format(events.length)
                  : rangeState === "pending"
                    ? "…"
                    : "—"}
                {!open && rangeState === "ready" && next && (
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
          <MeetingRangeStatus />
          {events.length ? (
            <ul className="journal-meeting-list grid gap-1 pb-1">
              {events.map((event) => {
                const content = (
                  <CalendarEventSummary
                    event={event}
                    date={date}
                    language={language}
                    recurring={recurringIds.has(event.id)}
                  />
                );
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
                      editable={!event.readOnly}
                      onOpenNote={openNote}
                      busy={busyMeeting === event.id}
                      noteActionDisabled={busyMeeting !== null || refreshOnly}
                      onAddNote={(audio) => void create(event, audio)}
                      onMode={(mode) => onEdit(event, mode)}
                    />
                  </li>
                );
              })}
            </ul>
          ) : (
            rangeState === "ready" && (
              <p className="px-3 py-2 text-sm text-muted-foreground">
                {t(isToday ? "No meetings today" : "No meetings on this day")}
              </p>
            )
          )}
          {error}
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
