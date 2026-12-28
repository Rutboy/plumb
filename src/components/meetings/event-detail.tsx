import { meetingDetailTime, MeetingActionsMenu } from "@/components/meeting-event-presentation";
import { useMeetingMaterials } from "./use-meeting-materials";
import { timeZoneSchema } from "@/lib/calendar/validation";
import type { MeetingDialogMode } from "@/components/meeting-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Plus, MoreHorizontal, Upload } from "lucide-react";
import { editorText } from "@/i18n";
import { useIsMobile } from "@/hooks/use-mobile";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { Snapshot } from "@/model";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@/components/ui/select";
import { Pencil, FileText, ExternalLink, Link2, Unlink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { calendarColor } from "./calendar-colors";
import { NavigationTooltip, NavigationTooltipButton } from "@/components/navigation/tooltip-button";
import { useJournalController } from "@/components/journal/shared/journal-controller";
import { MeetingDialog } from "@/components/meeting-dialog";
import { MeetingOverlay, type MeetingAnchor, type MeetingPresentation } from "./meeting-overlay";
import { MeetingNotePicker } from "./meeting-note-picker";
import { useMeetingsSession } from "./meetings-session";
import { notePathForId } from "@/lib/app-view";
import { local } from "@/platform";
import { eventDetailsSchema } from "@/lib/calendar/event-details";
import styles from "./meetings.module.css";
export function EventDetail({
  id,
  anchor,
  onClose,
  returnFocus,
}: {
  id: string;
  anchor: MeetingAnchor | null;
  onClose(): void;
  returnFocus(): void;
}) {
  const journal = useJournalController(),
    s = useMeetingsSession();
  const presentation: MeetingPresentation = {
    anchor: useIsMobile() ? null : anchor,
    side: s.view === "listWeek" || s.view === "timeGridDay" ? "bottom" : "right",
    returnFocus,
  };
  const [mode, setMode] = useState<MeetingDialogMode>();
  const openPickerAfterMenuClose = useRef(false);
  const materialsHeading = useRef<HTMLHeadingElement>(null);
  const [picker, setPicker] = useState(false),
    [error, setError] = useState("");
  const [selectedSpace, setSpaceId] = useState<string>(journal.activeSpace.id);
  const event = s.events.find((e) => e.id === id);
  const calendar = s.calendars.find((c) => c.id === event?.calendarId);
  const permittedSpaces = journal.spaces.filter((space) => calendar?.spaceIds?.includes(space.id));
  const spaceId = permittedSpaces.some((space) => space.id === selectedSpace) ? selectedSpace : journal.activeSpace.id;
  const [loaded, setLoaded] = useState<{ spaceId: string; data: Snapshot } | null>(null);
  const [refresh, retry] = useState(0);
  const materials = useMeetingMaterials(spaceId, () => {
    setPicker(false);
    if (spaceId !== journal.activeSpace.id) retry((n) => n + 1);
  });
  const busy = materials.busyMeeting !== null || materials.refreshOnly;
  const materialTrigger = useRef<HTMLButtonElement>(null);
  const attachTrigger = useRef<HTMLButtonElement>(null);
  const wasPicking = useRef(false);
  useEffect(() => {
    if (wasPicking.current && !picker && !busy) {
      (materialTrigger.current ?? attachTrigger.current ?? materialsHeading.current)?.focus({ preventScroll: true });
    }
    if (!busy) wasPicking.current = picker;
  }, [picker, busy]);
  useEffect(() => {
    if (spaceId === journal.activeSpace.id) return;
    let active = true;
    setLoaded(null);
    void local
      .snapshot(spaceId)
      .then((data) => {
        if (!active) return;
        if (!data.events.some((event) => event.id === id)) throw Error("missing");
        setLoaded({ spaceId, data });
      })
      .catch(() => {
        if (active) setError(editorText("Календарь недоступен."));
      });
    return () => {
      active = false;
    };
  }, [id, spaceId, journal.activeSpace.id, refresh]);
  const library = spaceId === journal.activeSpace.id ? journal.data : loaded?.spaceId === spaceId ? loaded.data : null;
  if (!event) return null;
  const dav = event.davWrite;
  const canEdit = !event.readOnly || Boolean(dav?.update);
  const canDelete = !event.readOnly || Boolean(dav?.delete || (dav?.recurring && dav.update));
  const modes: MeetingDialogMode[] = [];
  if (!event.readOnly || (dav?.update && dav.rule)) modes.push("recurrence");
  if (canDelete) modes.push("delete");
  const meeting = {
    ...event,
    details: eventDetailsSchema.safeParse({
      ...event.details,
      location: event.location,
      description: event.description,
    }).data,
  };
  const linkedNoteIds = library?.meetingNotes?.filter((m) => m.eventId === id).map((m) => m.noteId) ?? [];
  const notes = linkedNoteIds.flatMap(
    (noteId) => library?.notes.find((note) => note.id === noteId && !note.deletedAt) ?? [],
  );
  const time = meetingDetailTime(event, timeZoneSchema.safeParse(event.timeZone).data ?? s.timeZone);
  function openNote(noteId: string, audio = false) {
    journal.router.push(notePathForId(noteId, spaceId) + (audio ? "?audio=1" : ""));
    onClose();
  }
  if (mode)
    return (
      <MeetingDialog
        calendarId={event.calendarId}
        date={s.date}
        timeZone={s.timeZone}
        meeting={meeting}
        mode={mode}
        presentation={mode === "delete" ? undefined : presentation}
        onClose={() => setMode(undefined)}
      />
    );
  return (
    <MeetingOverlay
      presentation={presentation}
      title={meeting.title}
      closeLabel={editorText("Закрыть карточку встречи")}
      leading={
        calendar && (
          <span
            className={styles.dot}
            style={{ "--meeting-calendar-color": calendarColor(calendar.color) } as CSSProperties}
            aria-hidden="true"
          />
        )
      }
      locked={materials.busyMeeting !== null}
      onClose={onClose}
      actions={
        (canEdit || canDelete) && (
          <>
            {canEdit && (
              <NavigationTooltipButton
                variant="ghost"
                size="icon"
                aria-label={editorText("Редактировать")}
                disabled={busy}
                onClick={() => setMode("move")}
              >
                <Pencil />
              </NavigationTooltipButton>
            )}
            <MeetingActionsMenu
              event={meeting}
              editable
              busy={busy}
              modes={modes}
              showMaterials={false}
              onMode={setMode}
            />
          </>
        )
      }
    >
      <div className={styles.detailBlock}>
        <div className="grid gap-1">
          <p className="font-medium tabular-nums">{time.dateTime}</p>
          {time.secondary && <p className="text-muted-foreground">{time.secondary}</p>}
          <p className="text-muted-foreground">{calendar?.title}</p>
          {!canEdit && !canDelete && <p className="ui-meta">{editorText("Только чтение")}</p>}
          {meeting.icsSeries && !event.readOnly && (
            <p className="ui-meta">
              {editorText(
                "Правило повторения задано в файле .ics. Можно изменить отдельную встречу, остановить повторение или удалить серию.",
              )}
            </p>
          )}
        </div>
        {meeting.details?.description?.trim() && <p className="whitespace-pre-wrap">{meeting.details.description}</p>}
        {meeting.details?.location && <p>{meeting.details.location}</p>}
        {meeting.details?.callUrl && (
          <Button variant="outline" className="w-fit max-w-full" asChild>
            <a href={meeting.details.callUrl} target="_blank" rel="noopener noreferrer">
              <ExternalLink aria-hidden="true" />
              {editorText("Подключиться к звонку")}
            </a>
          </Button>
        )}
        {Boolean(meeting.details?.participants?.length) && (
          <div className="grid gap-1">
            <h3 className="font-medium">{editorText("Участники")}</h3>
            <ul>
              {meeting.details?.participants?.map((person, index) => (
                <li key={index}>
                  {person.name}
                  {person.name && person.email ? ` · ${person.email}` : person.email}
                </li>
              ))}
            </ul>
          </div>
        )}

        <section className={styles.materials} aria-label={editorText("Заметки")}>
          <div className="flex min-w-0 items-center gap-1">
            <h3 ref={materialsHeading} tabIndex={-1} className="flex-1 font-medium">
              {editorText("Заметки")}
            </h3>
            {permittedSpaces.length > 1 && (
              <Select
                value={spaceId}
                disabled={busy || picker}
                onValueChange={(next) => {
                  setError("");
                  materials.clearError();
                  setSpaceId(next);
                }}
              >
                <SelectTrigger aria-label={editorText("Заметки пространства")} className="min-w-0 max-w-44">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {permittedSpaces.map((space) => (
                    <SelectItem key={space.id} value={space.id} className="break-words">
                      {space.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {!picker && !!notes.length && (
              <DropdownMenu modal={false}>
                <NavigationTooltip label={editorText("Добавить материалы")} side="bottom">
                  <DropdownMenuTrigger asChild>
                    <Button
                      ref={materialTrigger}
                      variant="ghost"
                      size="icon"
                      disabled={busy}
                      aria-label={editorText("Добавить материалы")}
                    >
                      <Plus aria-hidden />
                    </Button>
                  </DropdownMenuTrigger>
                </NavigationTooltip>
                <DropdownMenuContent
                  align="end"
                  collisionPadding={12}
                  className={styles.actionMenu}
                  onCloseAutoFocus={(event) => {
                    if (!openPickerAfterMenuClose.current) return;
                    openPickerAfterMenuClose.current = false;
                    event.preventDefault();
                    setPicker(true);
                  }}
                >
                  <DropdownMenuItem onSelect={() => void materials.create(event, false, s.timeZone)}>
                    <FileText aria-hidden="true" />
                    {editorText("Создать заметку")}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => void materials.create(event, true, s.timeZone)}>
                    <Upload aria-hidden="true" />
                    {editorText("Загрузить аудио")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => {
                      openPickerAfterMenuClose.current = true;
                    }}
                  >
                    <Link2 aria-hidden="true" />
                    {editorText("Привязать заметку")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
          {!library ? (
            error ? (
              <Button
                variant="ghost"
                onClick={() => {
                  setError("");
                  retry((n) => n + 1);
                }}
              >
                {editorText("Повторить")}
              </Button>
            ) : (
              <span role="status">{editorText("Загружаем заметки…")}</span>
            )
          ) : picker ? (
            <MeetingNotePicker
              snapshot={library}
              linkedNoteIds={linkedNoteIds}
              locked={busy}
              onBack={() => {
                setPicker(false);
                materials.clearError();
              }}
              onSelect={(noteId) => void materials.commit({ kind: "linkMeetingNote", id, noteId })}
            />
          ) : (
            <>
              {notes.map((note) => (
                <div key={note.id} className={styles.noteRow}>
                  <Button variant="ghost" className={styles.noteLink} disabled={busy} onClick={() => openNote(note.id)}>
                    <FileText aria-hidden="true" />
                    <span className="min-w-0">{note.title || editorText("Без названия")}</span>
                  </Button>
                  {
                    <DropdownMenu modal={false}>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`${editorText("Действия заметки")} ${note.title}`}
                          disabled={busy}
                        >
                          <MoreHorizontal aria-hidden="true" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" collisionPadding={12} className={styles.actionMenu}>
                        <DropdownMenuItem onSelect={() => openNote(note.id, true)}>
                          <Upload aria-hidden="true" />
                          {editorText("Добавить аудио")}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() => void materials.commit({ kind: "unlinkMeetingNote", id, noteId: note.id })}
                        >
                          <Unlink aria-hidden="true" />
                          {editorText("Отвязать заметку")}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  }
                </div>
              ))}
              {!notes.length && (
                <div className="grid">
                  <Button
                    variant="ghost"
                    className="justify-start font-normal"
                    disabled={busy}
                    onClick={() => void materials.create(event, false, s.timeZone)}
                  >
                    <FileText aria-hidden="true" />
                    {editorText("Создать заметку")}
                  </Button>
                  <Button
                    variant="ghost"
                    className="justify-start font-normal"
                    disabled={busy}
                    onClick={() => void materials.create(event, true, s.timeZone)}
                  >
                    <Upload aria-hidden="true" />
                    {editorText("Создать заметку с аудио")}
                  </Button>
                  <Button
                    variant="ghost"
                    className="justify-start font-normal"
                    disabled={busy}
                    ref={attachTrigger}
                    onClick={() => setPicker(true)}
                  >
                    <Link2 aria-hidden="true" />
                    {editorText("Привязать заметку")}
                  </Button>
                </div>
              )}
            </>
          )}
        </section>
        {error && <p role="alert">{error}</p>}
        {materials.error}
      </div>
    </MeetingOverlay>
  );
}
