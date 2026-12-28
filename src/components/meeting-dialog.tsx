"use client";
import { editorText } from "@/i18n";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronUp, Trash2 } from "lucide-react";
import { NavigationTooltip } from "@/components/navigation/tooltip-button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TimePicker } from "@/components/ui/time-picker";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
} from "@/components/ui/alert-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { JournalDatePicker } from "@/components/journal-date-picker";
import { addCalendarDaysToDateKey, dateKeyToLocalDate, localDateToDateKey, type DateKey } from "@/lib/date";
import { timeZoneSchema } from "@/lib/calendar/validation";
import { meetingInterval } from "@/lib/meetings/time";
import { calendarDayDifference } from "@/lib/date";
import type { TaskRecurrence } from "@/lib/task-contract";
import { wallTimeSchema } from "@/lib/meetings/contract";
import { useJournalController } from "@/components/journal/shared/journal-controller";
import { useMeetingWrite } from "@/components/meetings/use-meeting-write";
import { local, uuid } from "@/platform";
import { uncertain, writeMessage, resolveWrite, type DavOperation } from "./meetings/dav-write";
import type { DavIntent } from "@/lib/calendar/types";
import type { EventRecord } from "@/model";
import { eventDetailsSchema, participantsFromText, participantsText } from "@/lib/calendar/event-details";
import { Textarea } from "@/components/ui/textarea";
import { defaultMeetingEnd, defaultMeetingStart, meetingWallFields } from "@/lib/meetings/ui-time";
import { MeetingOverlay, type MeetingPresentation } from "@/components/meetings/meeting-overlay";
import styles from "@/components/meetings/meetings.module.css";

export type MeetingDialogMode = "create" | "move" | "recurrence" | "delete";
export type MeetingDraftRange = { start: string; end: string; allDay: boolean };

function DescriptionField({
  value,
  disabled,
  onChange,
}: {
  value: string;
  disabled: boolean;
  onChange(value: string): void;
}) {
  const [expanded, setExpanded] = useState(Boolean(value.trim()));
  const field = useRef<HTMLTextAreaElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  useLayoutEffect(() => {
    if (!restoreFocus.current) return;
    if (expanded) field.current?.focus();
    else trigger.current?.focus({ preventScroll: true });
    restoreFocus.current = false;
  }, [expanded]);
  function toggle(open: boolean) {
    restoreFocus.current = true;
    setExpanded(open);
  }
  if (!expanded)
    return (
      <Button
        ref={trigger}
        type="button"
        variant="ghost"
        className="justify-start font-normal text-muted-foreground"
        disabled={disabled}
        onClick={() => toggle(true)}
      >
        {value.trim() ? editorText("Показать описание") : editorText("Добавить описание")}
      </Button>
    );
  return (
    <div className="grid gap-2">
      <div className="flex items-center gap-1">
        <Label htmlFor="meeting-description" className="flex-1">
          {editorText("Описание встречи")}
        </Label>
        {value.trim() && (
          <NavigationTooltip label={editorText("Удалить описание")} side="bottom">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={editorText("Удалить описание")}
              disabled={disabled}
              onClick={() => {
                onChange("");
                toggle(false);
              }}
            >
              <Trash2 aria-hidden="true" />
            </Button>
          </NavigationTooltip>
        )}
        <NavigationTooltip label={editorText("Свернуть описание")} side="bottom">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={editorText("Свернуть описание")}
            disabled={disabled}
            onClick={() => toggle(false)}
          >
            <ChevronUp aria-hidden="true" />
          </Button>
        </NavigationTooltip>
      </div>
      <Textarea
        ref={field}
        id="meeting-description"
        className={styles.descriptionInput}
        rows={3}
        maxLength={16000}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

function DetailField({
  filled,
  disabled,
  action,
  children,
}: {
  filled: boolean;
  disabled: boolean;
  action: string;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const field = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (expanded) field.current?.querySelector<HTMLElement>("input, textarea")?.focus();
  }, [expanded]);
  if (!expanded && !filled)
    return (
      <Button
        type="button"
        variant="ghost"
        className="justify-start font-normal text-muted-foreground"
        disabled={disabled}
        onClick={() => setExpanded(true)}
      >
        {action}
      </Button>
    );
  return (
    <div ref={field} className="grid gap-2">
      {children}
    </div>
  );
}
function DateControl({
  id,
  label,
  value,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  value: DateKey;
  disabled: boolean;
  onChange(value: DateKey): void;
}) {
  const [month, setMonth] = useState(() => dateKeyToLocalDate(value));
  const [open, setOpen] = useState(false);
  return (
    <div className="grid min-w-0 gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Popover
        modal
        open={open}
        onOpenChange={(next) => {
          if (next) setMonth(dateKeyToLocalDate(value));
          setOpen(next);
        }}
      >
        <PopoverTrigger asChild>
          <Button type="button" id={id} variant="outline" disabled={disabled} className="w-full justify-start">
            {value.split("-").reverse().join(".")}
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-80" align="start" collisionPadding={8}>
          <JournalDatePicker
            mode="single"
            required
            month={month}
            onMonthChange={setMonth}
            selected={dateKeyToLocalDate(value)}
            onSelect={(day) => {
              if (day) {
                onChange(localDateToDateKey(day));
                setOpen(false);
              }
            }}
          />
        </PopoverContent>
      </Popover>
    </div>
  );
}

export function MeetingDialog({
  date,
  meeting,
  mode,
  onClose,
  fields,
  initialStart,
  initialEnd,
  initialAllDay = false,
  timeZone,
  canSubmit = true,
  presentation,
  onDraftRange,
  calendarId,
}: {
  date: DateKey;
  spaceId?: string;
  meeting?: EventRecord;
  mode: MeetingDialogMode;
  onClose(): void;
  fields?: (pending: boolean) => ReactNode;
  initialStart?: { date: DateKey; time: string };
  initialEnd?: { date: DateKey; time: string };
  initialAllDay?: boolean;
  timeZone?: string;
  canSubmit?: boolean;
  presentation?: MeetingPresentation;
  onDraftRange?(range: MeetingDraftRange | null): void;
  calendarId: string;
  allDayEnabled?: boolean;
  detailsEnabled?: boolean;
}) {
  const journal = useJournalController();
  const selected = journal.data.calendars.find((c) => c.id === calendarId);
  const [workspace] = useState(journal.activeSpace.id);
  const [receipt, setReceipt] = useState<DavOperation>();
  const [confirmed, setConfirmed] = useState(false);
  const external = Boolean(selected?.dav || meeting?.davWrite || receipt);
  const [originalMeeting] = useState(meeting);
  const [dav, setDav] = useState(meeting?.davWrite);
  const [ack, setAck] = useState(false);
  const [requireAck, setRequireAck] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [retryable, setRetryable] = useState(false);
  const guests = dav?.hasGuests || requireAck;
  const slot = journal.data.slots?.find((s) => s.eventId === meeting?.id);
  const series = journal.data.series?.find((s) => s.id === slot?.seriesId);
  const recurrenceRule = dav?.rule ?? (series?.untilDate ? null : series?.definition.rule);
  const [zone] = useState(
    () =>
      timeZoneSchema.safeParse(meeting?.timeZone).data ?? timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
  const allDayEnabled = true,
    detailsEnabled = true;
  const [allDay, setAllDay] = useState(meeting?.allDay ?? initialAllDay);
  const [initial] = useState(() =>
    meeting
      ? meeting.allDay
        ? { date: meeting.start as DateKey, time: "09:00" }
        : meetingWallFields(new Date(meeting.start), zone)
      : (initialStart ?? (initialAllDay ? { date, time: "09:00" } : defaultMeetingStart(date, zone))),
  );
  const [end] = useState(() =>
    meeting?.allDay
      ? { date: addCalendarDaysToDateKey(meeting.end as DateKey, -1), time: "10:30" }
      : meeting
        ? meetingWallFields(new Date(meeting.end), zone)
        : initialEnd
          ? { ...initialEnd, ...(initialAllDay ? { date: addCalendarDaysToDateKey(initialEnd.date, -1) } : {}) }
          : initialAllDay
            ? { date: initial.date, time: "09:30" }
            : defaultMeetingEnd(initial.date, initial.time, zone),
  );
  const [title, setTitle] = useState(meeting?.title ?? "");
  const [description, setDescription] = useState(meeting?.details?.description ?? meeting?.description ?? "");
  const [location, setLocation] = useState(meeting?.details?.location ?? meeting?.location ?? ""),
    [callUrl, setCallUrl] = useState(meeting?.details?.callUrl ?? "");
  const [participants, setParticipants] = useState(() => participantsText(meeting?.details?.participants));
  const [startDate, setStartDate] = useState(initial.date),
    [startTime, setStartTime] = useState(initial.time);
  const [endDate, setEndDate] = useState(end.date),
    [endTime, setEndTime] = useState(end.time);
  const [repeat, setRepeat] = useState(
    mode === "recurrence" && meeting?.icsSeries
      ? "ORIGINAL"
      : recurrenceRule
        ? recurrenceRule.interval === 1
          ? recurrenceRule.unit
          : "CUSTOM"
        : "NONE",
  );
  const [unit, setUnit] = useState<"DAY" | "WEEK" | "MONTH" | "YEAR">(
    recurrenceRule?.unit === "WEEK" || recurrenceRule?.unit === "MONTH" || recurrenceRule?.unit === "YEAR"
      ? recurrenceRule.unit
      : "DAY",
  );
  const [interval, setInterval] = useState(String(recurrenceRule?.interval ?? 1));
  const [scope, setScope] = useState<"instance" | "series">(
    mode === "recurrence" || (mode === "delete" && dav?.recurring && !dav.update) ? "series" : "instance",
  );
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null);
  const { write, refreshOnly, refreshError } = useMeetingWrite();
  const locked = busy || refreshOnly || Boolean(receipt);
  const quickCreate = mode === "create" && Boolean(presentation);
  const pending = useRef(false);
  const [eventId] = useState(() => meeting?.id ?? uuid());
  const [seriesId] = useState(uuid);
  const validInterval = /^\d+$/.test(interval) && Number(interval) >= 1 && Number(interval) <= 365;
  const validStart = wallTimeSchema.safeParse(startTime).success,
    validEnd = wallTimeSchema.safeParse(endTime).success;
  // Reconstructing an unchanged wall time can move an event from the
  // second occurrence of a repeated hour to the first, or lose seconds.
  const keepInstants =
    meeting &&
    !meeting.allDay &&
    !allDay &&
    startDate === initial.date &&
    endDate === end.date &&
    startTime === initial.time &&
    endTime === end.time;
  const validTime = allDay
    ? endDate >= startDate
    : keepInstants || (validStart && validEnd && `${endDate}T${endTime}` > `${startDate}T${startTime}`);
  const rangeStart = allDay ? startDate : `${startDate}T${startTime}`;
  const rangeEnd = allDay ? addCalendarDaysToDateKey(endDate, 1) : `${endDate}T${endTime}`;
  useLayoutEffect(() => {
    onDraftRange?.(validTime ? { start: rangeStart, end: rangeEnd, allDay } : null);
  }, [allDay, onDraftRange, rangeStart, rangeEnd, validTime]);
  const invalidEnd = !validEnd || (validStart && !validTime);
  const details = eventDetailsSchema.safeParse({
    ...(description.trim() ? { description } : {}),
    ...(meeting?.details?.transparency ? { transparency: meeting.details.transparency } : {}),
    ...(location.trim() ? { location: location.trim() } : {}),
    ...(callUrl.trim() ? { callUrl: callUrl.trim() } : {}),
    ...(!external && participants.trim() ? { participants: participantsFromText(participants) } : {}),
  });
  const imported = mode === "recurrence" && Boolean(meeting?.icsSeries);
  const stopImported = imported && repeat === "NONE";
  const showRepeat = mode === "recurrence" || (mode === "create" && Boolean(presentation));
  const saveDisabled =
    repeat === "ORIGINAL" ||
    workspace !== journal.activeSpace.id ||
    Boolean(receipt) ||
    conflict ||
    Boolean(guests && !ack) ||
    (external && mode === "recurrence" && repeat === "NONE") ||
    (external && mode === "delete" && !(scope === "instance" && dav?.recurring ? dav.update : dav?.delete)) ||
    (showRepeat && repeat === "CUSTOM" && !validInterval) ||
    busy ||
    !canSubmit ||
    (mode !== "delete" && (!title.trim() || !validTime || !details.success));
  const heading = {
    create: editorText("Новая встреча"),
    move: editorText("Редактировать встречу"),
    recurrence: editorText("Повторять встречу"),
    delete: editorText("Удалить встречу?"),
  }[mode];
  function startChanged(day: DateKey, time: string) {
    setStartDate(day);
    setStartTime(time);
    if ((day !== startDate || time !== startTime) && wallTimeSchema.safeParse(time).success) {
      const value = allDay ? { date: day, time: "09:30" } : defaultMeetingEnd(day, time, zone);
      setEndDate(value.date);
      setEndTime(value.time);
    }
  }
  async function remote(input: Record<string, unknown>, refresh = false) {
    const revision = dav?.revision ?? selected?.dav?.revision;
    if (!revision || (meeting && !dav)) throw Error();
    const requestId = uuid();
    const intent: DavIntent = {
      requestId,
      calendar: calendarId,
      revision,
      event: meeting?.id,
      expectedEtag: dav?.etag,
      scope,
      day: startDate,
      input: meeting ? { ...input, acknowledgeGuests: ack } : { ...input, requestId },
      refresh,
    };
    await settle({ workspace, intent }, "submit");
  }
  async function reloadConfirmed() {
    try {
      await journal.reload();
      onClose();
    } catch {
      setError(editorText("Изменения сохранены. Не удалось обновить календарь."));
    }
  }
  async function settle(operation: DavOperation, action: "submit" | "check" | "retry") {
    setRetryable(false);
    const result = await resolveWrite(operation, action);
    const refresh = operation.intent.refresh;
    if (result.phase !== "confirmed") {
      if (!refresh) {
        if (uncertain(result) || result.phase === "unconfirmed") {
          setReceipt(operation);
          setRetryable(Boolean(result.retryable));
        } else if (result.phase === "failed") {
          setReceipt(undefined);
        }
      }
      if (result.problem === "conflict" && meeting) setConflict(true);
      if (result.problem === "guests") setRequireAck(true);
      setError(writeMessage(result));
      return;
    }
    if (!refresh) {
      setReceipt(operation);
      setConfirmed(true);
      return reloadConfirmed();
    }
    await journal.reload();
    const snapshot = await local.snapshot(operation.workspace);
    const latest = snapshot.events.find((e) => e.id === meeting?.id)?.davWrite;
    if (!latest) throw Error();
    setDav(latest);
    setAck(false);
    setConflict(false);
    setError(editorText("Данные обновлены. Проверьте черновик перед сохранением."));
  }
  async function check(retry = false) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      if (confirmed) await reloadConfirmed();
      else if (receipt) await settle(receipt, retry ? "retry" : "check");
      else await remote({}, true);
    } catch {
      setError(editorText("Не удалось обновить календарь."));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  const notice = external && (
    <div className="grid gap-2 text-sm text-muted-foreground">
      <p>
        {editorText("Изменения сохранятся в календаре")} «{selected?.name}».{" "}
        {meeting && editorText("Сервер может отправить уведомления гостям.")}
      </p>
      {guests && (
        <Label className="flex min-h-control items-center gap-3">
          <Checkbox checked={ack} disabled={locked} onCheckedChange={(v) => setAck(v === true)} />
          {editorText("Подтверждаю изменение и возможные уведомления")}
        </Label>
      )}
      {retryable && (
        <Button
          type="button"
          disabled={busy || journal.activeSpace.id !== workspace}
          variant="outline"
          onClick={() => void check(true)}
        >
          {editorText("Повторить")}
        </Button>
      )}
      {(conflict || receipt) && (
        <Button type="button" disabled={busy} variant="outline" onClick={() => void check()}>
          {editorText(receipt && !confirmed ? "Проверить результат" : "Обновить данные")}
        </Button>
      )}
    </div>
  );
  async function save() {
    if (pending.current || saveDisabled) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      if (external && mode === "delete") return await remote({ action: "delete" });
      if (mode === "delete" && meeting)
        await write({ kind: scope === "series" ? "deleteSeries" : "deleteEvent", id: meeting.id });
      else if (stopImported && meeting) await write({ kind: "setRecurrence", id: meeting.id, definition: null });
      else {
        const time = {
          date: startDate,
          startTime,
          endDate: allDay ? addCalendarDaysToDateKey(endDate, 1) : endDate,
          endTime,
          timeZone: zone,
          allDay,
        };
        const intervalData = keepInstants ? null : meetingInterval(time);
        const original = meeting?.sourceTime
          ? (journal.data.events.find((e) => e.id === meeting.id) ?? meeting)
          : meeting;
        const start = intervalData ? (intervalData.allDayStart ?? intervalData.startAt.toISOString()) : original!.start,
          finish = intervalData ? (intervalData.allDayEnd ?? intervalData.endAt.toISOString()) : original!.end;
        const event = {
          id: eventId,
          calendarId,
          title: title.trim(),
          start,
          end: finish,
          allDay,
          timeZone: zone,
          location,
          description,
          details: details.data,
          noteId: null,
          importKey: meeting?.importKey ?? null,
        };
        const recurrence: TaskRecurrence | null =
          repeat === "NONE"
            ? null
            : {
                version: 1,
                unit: repeat === "CUSTOM" ? unit : (repeat as TaskRecurrence["unit"]),
                interval: repeat === "CUSTOM" ? Number(interval) : 1,
                startDate: series?.definition.rule.startDate ?? startDate,
              };

        if (external) {
          if (mode === "create")
            return await remote({ ...time, title: event.title, details: event.details, recurrence });
          if (mode === "recurrence") return await remote({ action: "recurrence", recurrence });
          const seriesTimeChanged = !(
            keepInstants ||
            (allDay && originalMeeting?.allDay && startDate === initial.date && endDate === end.date)
          );
          const changedFields = [
            description !== (originalMeeting?.details?.description ?? originalMeeting?.description ?? "") &&
              "description",
            location !== (originalMeeting?.details?.location ?? originalMeeting?.location ?? "") && "location",
            callUrl !== (originalMeeting?.details?.callUrl ?? "") && "conference",
          ].filter(Boolean);
          return await remote({
            ...time,
            action: "move",
            seriesTimeChanged,
            ...(title !== originalMeeting?.title ? { title: event.title } : {}),
            ...(changedFields.length ? { details: event.details, changedFields } : {}),
          });
        }
        const definition = recurrence
          ? {
              ...(series?.definition ?? {
                title: event.title,
                startTime: allDay ? "00:00" : startTime,
                endTime: allDay ? "00:00" : endTime,
                allDay,
                endDayOffset: calendarDayDifference(startDate, time.endDate),
                timeZone: zone,
                details: event.details,
              }),
              rule: recurrence,
            }
          : null;
        if (mode === "recurrence") await write({ kind: "setRecurrence", id: event.id, definition });
        else if (mode === "create" && definition) await write({ kind: "createSeries", event, seriesId, definition });
        else await write({ kind: "event", event });
      }
      onClose();
    } catch (reason) {
      setError(
        imported && reason === "conflict"
          ? editorText(
              "На одну дату приходится несколько встреч. Выберите другую встречу для начала серии или сохраните исходное правило.",
            )
          : editorText("Не удалось сохранить встречу. Проверьте дату и время и попробуйте ещё раз."),
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  const footer = (
    <>
      {mode === "delete" ? (
        <AlertDialogCancel disabled={busy}>{editorText("Отмена")}</AlertDialogCancel>
      ) : (
        !quickCreate && (
          <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
            {editorText("Отмена")}
          </Button>
        )
      )}
      <Button
        type={mode === "delete" ? "button" : "submit"}
        variant={mode === "delete" ? "destructive" : "default"}
        disabled={saveDisabled}
        onClick={mode === "delete" ? () => void save() : undefined}
      >
        {busy
          ? editorText("Сохранение…")
          : refreshOnly
            ? editorText("Повторить")
            : mode === "delete"
              ? editorText("Удалить")
              : mode === "create"
                ? editorText("Создать встречу")
                : editorText(stopImported ? "Остановить повторение" : imported ? "Заменить правило" : "Сохранить")}
      </Button>
    </>
  );
  if (mode === "delete")
    return (
      <AlertDialog
        open
        onOpenChange={(open) => {
          if (!open && !busy) onClose();
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{heading}</AlertDialogTitle>
            <AlertDialogDescription>
              {meeting?.title && <>«{meeting.title}». </>}
              {editorText("Связанные заметки останутся в своих пространствах.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {notice}
          {(series || meeting?.icsSeries || dav?.recurring) && (
            <div className="grid gap-2">
              <Label htmlFor="meeting-delete-scope">{editorText("Что удалить")}</Label>
              <Select value={scope} disabled={locked} onValueChange={(value) => setScope(value as typeof scope)}>
                <SelectTrigger id="meeting-delete-scope" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem disabled={Boolean(dav && !dav.update)} value="instance">
                    {editorText("Удалить только эту встречу")}
                  </SelectItem>
                  <SelectItem disabled={Boolean(dav && !dav.delete)} value="series">
                    {editorText("Удалить всю серию")}
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {refreshError ?? error}
            </p>
          )}
          <AlertDialogFooter>{footer}</AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    );
  const calendarFields = typeof fields === "function" ? fields(locked) : fields;
  const form = (
    <form
      aria-label={heading}
      className={presentation ? styles.quickForm : "grid min-w-0 gap-4"}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {!presentation && (
        <DialogHeader>
          <DialogTitle>{heading}</DialogTitle>
          {mode !== "create" && !imported && (
            <DialogDescription>
              {mode === "move"
                ? editorText("Изменится только эта встреча. Связанная заметка сохранится.")
                : editorText("Встречи повторяются по местному времени выбранного часового пояса.")}
            </DialogDescription>
          )}
        </DialogHeader>
      )}
      {(mode === "create" || mode === "move") && (
        <div className="grid gap-2">
          <Label htmlFor="meeting-title" className={presentation ? "sr-only" : undefined}>
            {editorText("Название")}
          </Label>
          <Input
            id="meeting-title"
            autoFocus
            required
            maxLength={200}
            placeholder={presentation ? editorText("Название встречи") : undefined}
            className={presentation ? "font-medium" : undefined}
            value={title}
            disabled={locked}
            onChange={(event) => setTitle(event.target.value)}
          />
        </div>
      )}
      {(mode === "create" || mode === "move") && (
        <>
          {(allDayEnabled || meeting?.allDay) && (
            <Label className="flex min-h-control items-center gap-3">
              <Checkbox checked={allDay} disabled={locked} onCheckedChange={(value) => setAllDay(value === true)} />
              {editorText("Весь день")}
            </Label>
          )}
          <div className={presentation ? styles.quickDates : "grid gap-4"}>
            <div className={presentation ? styles.quickDateRow : "grid grid-cols-2 items-end gap-4"}>
              <DateControl
                id="meeting-date"
                label={editorText("Дата")}
                value={startDate}
                disabled={locked}
                onChange={(day) => startChanged(day, startTime)}
              />
              {!allDay && (
                <div className="grid min-w-0 gap-2">
                  <Label htmlFor="meeting-start">{editorText("Начало")}</Label>
                  <TimePicker
                    id="meeting-start"
                    label={editorText("Начало")}
                    value={startTime}
                    disabled={locked}
                    aria-invalid={!validStart}
                    aria-describedby={!validStart ? "meeting-time-error" : undefined}
                    onChange={(time) => startChanged(startDate, time)}
                  />
                </div>
              )}
            </div>
            <div className={presentation ? styles.quickDateRow : "grid grid-cols-2 items-end gap-4"}>
              <DateControl
                id="meeting-end-date"
                label={allDay ? editorText("Последний день") : editorText("Дата завершения")}
                value={endDate}
                disabled={locked}
                onChange={setEndDate}
              />
              {!allDay && (
                <div className="grid min-w-0 gap-2">
                  <Label htmlFor="meeting-end">{editorText("Завершение")}</Label>
                  <TimePicker
                    id="meeting-end"
                    label={editorText("Завершение")}
                    value={endTime}
                    disabled={locked}
                    aria-invalid={invalidEnd}
                    aria-describedby={invalidEnd ? "meeting-time-error" : undefined}
                    onChange={setEndTime}
                  />
                </div>
              )}
            </div>
          </div>
          {!validTime && (
            <p id="meeting-time-error" role="alert" className="text-sm text-destructive">
              {!validStart || !validEnd
                ? editorText("Укажите время в формате ЧЧ:ММ.")
                : editorText("Завершение должно быть позже начала.")}
            </p>
          )}
        </>
      )}
      {presentation && calendarFields && <div className={styles.quickCalendar}>{calendarFields}</div>}
      {notice}
      {dav?.recurring && mode === "move" && (
        <div className="grid gap-2">
          <Label htmlFor="meeting-external-scope">{editorText("Область изменения")}</Label>
          <Select value={scope} disabled={locked} onValueChange={(v) => setScope(v as typeof scope)}>
            <SelectTrigger id="meeting-external-scope">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="instance">{editorText("Только эта встреча")}</SelectItem>
              <SelectItem value="series">{editorText("Вся серия")}</SelectItem>
            </SelectContent>
          </Select>
          {scope === "series" && (
            <p className="ui-meta">{editorText("Дата начала серии сохранится. Изменятся время и длительность.")}</p>
          )}
        </div>
      )}
      {stopImported && (
        <p className="text-sm">
          {editorText(
            "Серия закончится в исходную дату этой встречи. Изменённые встречи и связанные заметки сохранятся.",
          )}
        </p>
      )}
      {showRepeat && (
        <>
          <div className={presentation ? "grid min-w-0 gap-2 " + styles.quickRepeat : "grid gap-2"}>
            <Label htmlFor="meeting-repeat">{editorText("Повторение")}</Label>
            <Select value={repeat} disabled={locked} onValueChange={setRepeat}>
              <SelectTrigger id="meeting-repeat" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {imported && <SelectItem value="ORIGINAL">{editorText("Правило из файла .ics")}</SelectItem>}
                {(!external || mode === "create") && <SelectItem value="NONE">{editorText("Не повторять")}</SelectItem>}
                <SelectItem value="DAY">{editorText("Каждый день")}</SelectItem>
                <SelectItem value="WEEKDAY">{editorText("По будням")}</SelectItem>
                <SelectItem value="WEEK">{editorText("Каждую неделю")}</SelectItem>
                <SelectItem value="MONTH">{editorText("Каждый месяц")}</SelectItem>
                <SelectItem value="YEAR">{editorText("Каждый год")}</SelectItem>
                <SelectItem value="CUSTOM">{editorText("Свой интервал")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {repeat === "CUSTOM" && (
            <>
              <div className="flex items-end gap-2">
                <div className="grid w-24 gap-2">
                  <Label htmlFor="meeting-interval">{editorText("Каждые")}</Label>
                  <Input
                    id="meeting-interval"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={365}
                    value={interval}
                    disabled={locked}
                    aria-invalid={!validInterval}
                    aria-describedby={!validInterval ? "meeting-interval-error" : undefined}
                    onChange={(event) => setInterval(event.target.value)}
                  />
                </div>
                <Select value={unit} disabled={locked} onValueChange={(value) => setUnit(value as typeof unit)}>
                  <SelectTrigger aria-label={editorText("Единица повторения")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="DAY">{editorText("дней")}</SelectItem>
                    <SelectItem value="WEEK">{editorText("недель")}</SelectItem>
                    <SelectItem value="MONTH">{editorText("месяцев")}</SelectItem>
                    <SelectItem value="YEAR">{editorText("лет")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {!validInterval && (
                <p id="meeting-interval-error" role="alert" className="text-sm text-destructive">
                  {editorText("Укажите целое число от 1 до 365.")}
                </p>
              )}
            </>
          )}
          {imported && !stopImported && (
            <p className="text-sm text-muted-foreground">
              {editorText(
                "Новое правило заменит расписание из файла .ics, включая дополнительные и исключённые даты. Серия начнётся с выбранной встречи.",
              )}
            </p>
          )}
          {mode === "recurrence" && (
            <p className="text-sm text-muted-foreground">
              {editorText("Правило применяется к серии. Переносы и удаления отдельных встреч сохраняются.")}
            </p>
          )}
        </>
      )}
      {detailsEnabled && (mode === "create" || mode === "move") && (
        <div className={styles.quickDetails}>
          <DescriptionField value={description} disabled={locked} onChange={setDescription} />
          {(!quickCreate || external) && (
            <DetailField filled={Boolean(location)} disabled={locked} action={editorText("Добавить место")}>
              <Label htmlFor="meeting-location">{editorText("Место")}</Label>
              <Input
                id="meeting-location"
                maxLength={1000}
                value={location}
                disabled={locked}
                onChange={(event) => setLocation(event.target.value)}
              />
            </DetailField>
          )}
          {(!quickCreate || external) && (
            <DetailField filled={Boolean(callUrl)} disabled={locked} action={editorText("Добавить ссылку на звонок")}>
              <Label htmlFor="meeting-call-url">{editorText("Ссылка на звонок")}</Label>
              <Input
                id="meeting-call-url"
                type="url"
                maxLength={2000}
                value={callUrl}
                disabled={locked}
                onChange={(event) => setCallUrl(event.target.value)}
                aria-describedby={!details.success ? "meeting-details-error" : undefined}
              />
            </DetailField>
          )}
          {!quickCreate && !external && (
            <DetailField filled={Boolean(participants)} disabled={locked} action={editorText("Добавить участников")}>
              <Label htmlFor="meeting-participants">{editorText("Участники")}</Label>
              <Textarea
                id="meeting-participants"
                maxLength={20000}
                value={participants}
                disabled={locked}
                onChange={(event) => setParticipants(event.target.value)}
              />
              <p className="ui-meta text-muted-foreground">
                {editorText("По одному имени или адресу в строке. Приглашения не отправляются.")}
              </p>
            </DetailField>
          )}
          {!details.success && (
            <p id="meeting-details-error" role="alert" className="text-sm text-destructive">
              {editorText(
                "Проверьте HTTPS-ссылку и участников: до 100 строк, имя до 200 символов, корректные адреса почты.",
              )}
            </p>
          )}
        </div>
      )}
      {!presentation && calendarFields}
      {!presentation && (
        <p className="text-xs text-muted-foreground">
          {editorText("Часовой пояс:")} {zone}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {refreshError ?? error}
        </p>
      )}
      <DialogFooter className={presentation ? styles.quickFooter : undefined}>{footer}</DialogFooter>
    </form>
  );
  const openChanged = (open: boolean) => {
    if (!open && !busy) onClose();
  };
  if (presentation)
    return (
      <MeetingOverlay presentation={presentation} title={heading} locked={busy} onClose={onClose}>
        {form}
      </MeetingOverlay>
    );
  return (
    <Dialog open onOpenChange={openChanged}>
      <DialogContent closeDisabled={busy} {...(mode === "create" ? { "aria-describedby": undefined } : {})}>
        {form}
      </DialogContent>
    </Dialog>
  );
}
