import { uuid } from "@/platform";
import { writeMessage, uncertain, resolveWrite, type DavOperation, type Recovery } from "./dav-write";
import type { DavIntent, DavWrite } from "@/lib/calendar/types";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogCancel,
  AlertDialogFooter,
} from "@/components/ui/alert-dialog";
import { useMeetingWrite } from "./use-meeting-write";
import { focusCalendarTrigger } from "./calendar-focus";
import { getLanguage } from "@/i18n";
import { editorText } from "@/i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import FullCalendar, { useCalendarController, type EventDropInfo, type EventResizeDoneInfo } from "@fullcalendar/react";
import dayGrid from "@fullcalendar/react/daygrid";
import timeGrid from "@fullcalendar/react/timegrid";
import list from "@fullcalendar/react/list";
import interaction from "@fullcalendar/react/interaction";
import ru from "@fullcalendar/react/locales/ru";
import "@fullcalendar/react/skeleton.css";
import { ChevronLeft, ChevronRight, PanelLeft, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { JournalDatePicker } from "@/components/journal-date-picker";
import type { MeetingDraftRange } from "@/components/meeting-dialog";
import { useJournalController } from "@/components/journal/shared/journal-controller";
import { useJournalNavigation } from "@/components/navigation/journal-navigation-state";
import { NavigationTooltip } from "@/components/navigation/tooltip-button";
import { dateKeyInTimeZone, dateKeyToLocalDate, localDateToDateKey, parseDateKey } from "@/lib/date";
import { defaultMeetingStart, meetingWallFields } from "@/lib/meetings/ui-time";
import {
  calendarViews,
  MeetingRangeStatus,
  useMeetingsSession,
  type MeetingCalendarView,
  type MeetingSeed,
} from "./meetings-session";
import { calendarColor } from "./calendar-colors";
import { MeetingsOverlays } from "./meetings-overlays";
import type { MeetingAnchor } from "./meeting-overlay";
import { CalendarTimeZone } from "./calendar-time-zone";
import styles from "./meetings.module.css";

const plugins = [dayGrid, timeGrid, list, interaction];
const calendarViewStyles = {
  dayGrid: {
    listItemEventInnerClass: styles.monthInner,
    listItemEventTimeClass: styles.monthTime,
    listItemEventTitleClass: styles.monthTitle,
    listItemEventClass: styles.monthEvent,
  },
};
const isTimeGrid = (view: string) => view === "timeGridDay" || view === "timeGridWeek";
function scrollTime(zone: string, now = new Date()) {
  const [hour, minute] = meetingWallFields(now, zone).time.split(":").map(Number);
  return { minutes: Math.max(0, hour * 60 + minute - 60) };
}

function selectionPoint(event: MouseEvent | TouchEvent, fallback: HTMLElement): MeetingSeed["anchor"] {
  const point = "changedTouches" in event ? event.changedTouches[0] : event;
  if (!point || !Number.isFinite(point.clientX) || !Number.isFinite(point.clientY)) return fallback;
  const cell = document.elementFromPoint(point.clientX, point.clientY)?.closest("[data-date], [data-time]") ?? fallback;
  const initial = cell.getBoundingClientRect();
  const x = point.clientX - initial.x,
    y = point.clientY - initial.y;
  return {
    contextElement: cell,
    getBoundingClientRect() {
      const bounds = cell.getBoundingClientRect();
      return new DOMRect(bounds.x + x, bounds.y + y, 1, 1);
    },
  };
}

export function MeetingsPage() {
  const s = useMeetingsSession(),
    journal = useJournalController(),
    nav = useJournalNavigation();
  const controller = useCalendarController();
  const createButton = useRef<HTMLButtonElement>(null);
  const dateButton = useRef<HTMLButtonElement>(null);
  const engine = useRef<HTMLDivElement>(null);
  const lastTimeGrid = useRef<{ view: string; zone: string; containsToday: boolean } | null>(null);
  const previousHeading = useRef<HTMLElement | null>(null);
  const { write, refreshOnly, refreshError } = useMeetingWrite();
  const [saving, setSaving] = useState(false),
    [saveError, setSaveError] = useState("");
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const [eventAnchor, setEventAnchor] = useState<MeetingAnchor | null>(null);
  const lastEventBounds = useRef<DOMRect | null>(null);
  const moreTrigger = useRef<HTMLElement | null>(null);
  const pending = useRef(false),
    live = useRef(true);
  const [confirmMove, setConfirmMove] = useState<DavOperation>();
  const [remoteFailure, setRemoteFailure] = useState<Recovery>();
  const [remoteError, setRemoteError] = useState("");
  const [failed, setFailed] = useState<import("@/model").EventMove | null>(null);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useEffect(() => {
    const current = controller.getDate();
    if (current && dateKeyInTimeZone(current, s.timeZone) !== s.date) controller.gotoDate(s.date);
  }, [controller, s.date, s.timeZone]);
  useEffect(() => {
    if (controller.view && controller.view.type !== s.view) controller.changeView(s.view);
  }, [controller, s.view]);
  const writable = s.calendars.filter((c) => !c.subscription && (!c.dav || c.dav.rights?.create));
  const canCreate = writable.length > 0;
  const { rangeEvents } = s;
  const events = useMemo(() => {
    const query = s.query.trim().toLocaleLowerCase("ru");
    const calendars = new Map(s.calendars.map((calendar) => [calendar.id, calendar]));
    const hidden = new Set(s.hidden);
    return (
      rangeEvents
        ?.filter(
          (event) =>
            calendars.has(event.calendarId) &&
            !hidden.has(event.calendarId) &&
            (!query ||
              event.title.toLocaleLowerCase("ru").includes(query) ||
              calendars.get(event.calendarId)?.title.toLocaleLowerCase("ru").includes(query)),
        )
        .map((event) => ({
          id: event.id,
          title: event.title,
          start: event.start,
          end: event.end,
          allDay: event.allDay,
          color: calendarColor(event.color),
          editable: !event.readOnly || Boolean(event.davWrite?.update),
          extendedProps: { davWrite: event.davWrite },
        })) ?? []
    );
  }, [rangeEvents, s.hidden, s.query, s.calendars]);
  const returnCreateFocus = useCallback(() => {
    focusCalendarTrigger(previousHeading.current, createButton.current, dateButton.current);
  }, []);
  const { eventTrigger } = s;
  const selectedId = s.selectedId;
  useEffect(() => {
    const root = engine.current;
    if (!root || !selectedId) return;
    const selector = `[data-meeting-id="${CSS.escape(selectedId)}"]`;
    const observer = new MutationObserver(() => {
      if (eventTrigger.current?.isConnected && eventTrigger.current.getClientRects().length) return;
      const replacement = Array.from(root.querySelectorAll<HTMLElement>(selector)).find(
        (element) => element.getClientRects().length,
      );
      if (replacement) {
        lastEventBounds.current = replacement.getBoundingClientRect();
        eventTrigger.current = replacement;
        setEventAnchor(replacement);
      } else if (eventTrigger.current) {
        eventTrigger.current = null;
        const bounds = lastEventBounds.current;
        if (bounds) setEventAnchor({ contextElement: root, getBoundingClientRect: () => bounds });
      }
    });
    observer.observe(root, { childList: true, subtree: true });
    const overflow = eventTrigger.current?.closest(`.${styles.calendarPopover}`);
    if (overflow?.parentNode && !root.contains(overflow)) observer.observe(overflow.parentNode, { childList: true });
    return () => observer.disconnect();
  }, [eventTrigger, selectedId]);
  const returnEventFocus = () => {
    focusCalendarTrigger(eventTrigger.current, moreTrigger.current, createButton.current, dateButton.current);
  };
  const from = s.period?.from,
    to = s.period?.to;
  const previewDraft = useCallback(
    (range: MeetingDraftRange | null, color: string) => {
      const api = controller.view?.calendar;
      engine.current?.style.setProperty("--meeting-selection-color", color);
      if (!range || !from || !to || range.end <= (range.allDay ? from : `${from}T00:00`) || range.start >= to) {
        api?.unselect();
        return;
      }
      // FullCalendar dispatches select again for this call, but without a jsEvent.
      api?.select(range);
    },
    [controller, from, to],
  );
  useEffect(() => {
    if (!s.seed) previewDraft(null, "var(--brand)");
  }, [s.seed, previewDraft]);
  const closeCreate = () => {
    s.setSeed(null);
    previewDraft(null, "var(--brand)");
  };
  const openCreate = (seed: MeetingSeed, trigger?: HTMLElement | null) => {
    if (!canCreate || saving || s.seed || s.selectedId) return;
    const origin = trigger ?? seed.anchor?.contextElement;
    if (origin instanceof HTMLElement && !origin.hasAttribute("tabindex") && origin.tabIndex < 0) origin.tabIndex = -1;
    previousHeading.current = origin instanceof HTMLElement ? origin : null;
    s.setSeed(seed);
  };
  function goToday() {
    const now = new Date(),
      today = dateKeyInTimeZone(now, s.timeZone);
    const view = controller.view;
    controller.today();
    if (view && isTimeGrid(view.type) && view.currentStart <= now && now < view.currentEnd) {
      view.calendar.scrollToTime(scrollTime(s.timeZone, now));
    }
    s.setDate(today, true);
  }
  async function saveMove(event: import("@/model").EventMove) {
    if (pending.current) return false;
    pending.current = true;
    setSaving(true);
    setSaveError("");
    try {
      await write(event);
      if (live.current) setFailed(null);
      return true;
    } catch {
      if (live.current) {
        setFailed(event);
        setSaveError(editorText("Не удалось сохранить перенос."));
      }
      return false;
    } finally {
      pending.current = false;
      if (live.current) setSaving(false);
    }
  }
  async function remoteMove(operation: DavOperation, action: Recovery["action"] | "submit" = "submit") {
    if (pending.current) return false;
    const { intent, workspace } = operation;
    pending.current = true;
    setSaving(true);
    setRemoteFailure(undefined);
    setRemoteError("");
    let confirmed = action === "reload";
    try {
      const result = confirmed
        ? { phase: "confirmed" as const }
        : await resolveWrite(operation, action === "retry" || action === "check" ? action : "submit");
      if (result.phase === "confirmed") {
        confirmed = true;
        await journal.reload();
        return true;
      }
      if (result.problem === "guests") setConfirmMove(operation);
      else {
        if (result.problem === "conflict")
          setRemoteFailure({ workspace, intent: { ...intent, refresh: true, requestId: uuid() }, action: "refresh" });
        else if (uncertain(result))
          setRemoteFailure({ workspace, intent, action: result.retryable ? "retry" : "check" });
        setRemoteError(writeMessage(result));
      }
    } catch {
      setRemoteFailure({ workspace, intent, action: confirmed ? "reload" : "check" });
      setRemoteError(
        editorText(
          confirmed
            ? "Изменения сохранены. Не удалось обновить календарь."
            : "Результат неизвестен. Изменение не повторяется автоматически.",
        ),
      );
    } finally {
      pending.current = false;
      setSaving(false);
    }
    return false;
  }
  async function move(info: EventDropInfo | EventResizeDoneInfo) {
    const event = journal.data.events.find((e) => e.id === info.event.id);
    const grant = info.oldEvent.extendedProps.davWrite as DavWrite | undefined;
    if (
      !event ||
      (event.readOnly && !grant?.update) ||
      pending.current ||
      (event.readOnly && remoteFailure && remoteFailure.action !== "refresh") ||
      !info.event.start ||
      !info.event.end
    ) {
      info.revert();
      return;
    }
    const allDay = info.event.allDay;
    const start = allDay ? info.event.startStr.slice(0, 10) : info.event.start.toISOString();
    const end = allDay ? info.event.endStr.slice(0, 10) : info.event.end.toISOString();
    if (event.readOnly && grant) {
      const a = allDay ? { date: start, time: "00:00" } : meetingWallFields(info.event.start, s.timeZone);
      const b = allDay ? { date: end, time: "00:00" } : meetingWallFields(info.event.end, s.timeZone);
      const intent: DavIntent = {
        requestId: uuid(),
        calendar: event.calendarId,
        revision: grant.revision,
        event: event.id,
        day: a.date,
        scope: "instance",
        expectedEtag: grant.etag,
        input: {
          action: "move",
          date: a.date,
          startTime: a.time,
          endDate: b.date,
          endTime: b.time,
          timeZone: s.timeZone,
          allDay,
          seriesTimeChanged: true,
          acknowledgeGuests: false,
        },
      };
      const operation = { workspace: journal.activeSpace.id, intent };
      if (grant.hasGuests) {
        info.revert();
        setConfirmMove(operation);
        return;
      }
      if (!(await remoteMove(operation))) info.revert();
      return;
    }
    if (
      !(await saveMove({
        kind: "moveEvent",
        id: event.id,
        previousStart: event.start,
        previousEnd: event.end,
        timeZone: s.timeZone,
        start,
        end,
        allDay,
      }))
    )
      info.revert();
  }
  const title = controller.view
    ? new Intl.DateTimeFormat(getLanguage(), {
        day: "numeric",
        month: "long",
        year: "numeric",
        timeZone: s.timeZone,
      }).formatRange(controller.view.currentStart, new Date(+controller.view.currentEnd - 1))
    : new Intl.DateTimeFormat(getLanguage(), { day: "numeric", month: "long", year: "numeric" }).format(
        dateKeyToLocalDate(s.date),
      );
  return (
    <section className={`${styles.page} ${styles.colors}`} aria-label={editorText("Календарь встреч")}>
      <div className={styles.toolbar}>
        <div className={styles.dateNavigation}>
          {!nav.pinned && (
            <NavigationTooltip label={editorText("Показать сайдбар встреч")} side="bottom">
              <Button
                variant="ghost"
                size="icon"
                className="hidden md:inline-flex"
                aria-label={editorText("Показать сайдбар встреч")}
                onClick={() => nav.pin(true)}
              >
                <PanelLeft aria-hidden="true" />
              </Button>
            </NavigationTooltip>
          )}
          <Popover open={datePickerOpen} onOpenChange={setDatePickerOpen}>
            <PopoverTrigger asChild>
              <Button
                ref={dateButton}
                variant="ghost"
                className={styles.period}
                aria-label={editorText("Выбрать дату")}
              >
                {title}
              </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-80">
              <JournalDatePicker
                mode="single"
                required
                selected={dateKeyToLocalDate(s.date)}
                defaultMonth={dateKeyToLocalDate(s.date)}
                onSelect={(day) => {
                  if (day) {
                    s.setDate(localDateToDateKey(day));
                    setDatePickerOpen(false);
                  }
                }}
              />
            </PopoverContent>
          </Popover>
        </div>
        <div className={styles.viewNavigation}>
          <Button variant="outline" onClick={goToday}>
            {editorText("Сегодня")}
          </Button>
          <NavigationTooltip label={editorText("Предыдущий период")} side="bottom">
            <Button
              variant="ghost"
              size="icon"
              aria-label={editorText("Предыдущий период")}
              onClick={() => controller.prev()}
            >
              <ChevronLeft className="size-5" aria-hidden="true" />
            </Button>
          </NavigationTooltip>
          <NavigationTooltip label={editorText("Следующий период")} side="bottom">
            <Button
              variant="ghost"
              size="icon"
              aria-label={editorText("Следующий период")}
              onClick={() => controller.next()}
            >
              <ChevronRight className="size-5" aria-hidden="true" />
            </Button>
          </NavigationTooltip>
          <Select value={s.view} onValueChange={(value) => s.setView(value as MeetingCalendarView)}>
            <SelectTrigger aria-label={editorText("Вид календаря")} className={styles.viewSelect}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {calendarViews.map((v) => (
                <SelectItem key={v.id} value={v.id}>
                  {v.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {!isTimeGrid(s.view) && <CalendarTimeZone value={s.timeZone} date={s.date} onChange={s.setTimeZone} />}
        </div>
        <Button
          ref={createButton}
          className={styles.create}
          aria-label={editorText("Новая встреча")}
          disabled={!canCreate || saving}
          onClick={(event) => {
            const now = new Date();
            const start =
              s.date === dateKeyInTimeZone(now, s.timeZone)
                ? defaultMeetingStart(s.date, s.timeZone, now)
                : { date: s.date, time: "09:00" };
            openCreate({ start, allDay: false, anchor: event.currentTarget }, event.currentTarget);
          }}
        >
          <Plus aria-hidden="true" />
          <span className={styles.createLabel}>{editorText("Новая встреча")}</span>
        </Button>
      </div>
      {!writable.length && (
        <div className={styles.status}>
          {editorText("Нет календарей с правом создания встреч.")}
          {journal.activeSpace.role !== "VIEWER" && (
            <Button variant="ghost" onClick={() => s.setCalendarDialog("new")}>
              {editorText("Создать календарь")}
            </Button>
          )}
        </div>
      )}
      <MeetingRangeStatus />
      {confirmMove && (
        <AlertDialog
          open
          onOpenChange={(open) => {
            if (!open) setConfirmMove(undefined);
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{editorText("Подтвердите перенос встречи")}</AlertDialogTitle>
              <AlertDialogDescription>
                {editorText("Сервер может отправить уведомления гостям.")}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{editorText("Отмена")}</AlertDialogCancel>
              <Button
                disabled={journal.activeSpace.id !== confirmMove.workspace}
                onClick={() => {
                  setConfirmMove(undefined);
                  void remoteMove({
                    workspace: confirmMove.workspace,
                    intent: {
                      ...confirmMove.intent,
                      requestId: uuid(),
                      input: { ...confirmMove.intent.input, acknowledgeGuests: true },
                    },
                  });
                }}
              >
                {editorText("Подтверждаю изменение и возможные уведомления")}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
      {remoteError && (
        <div className={styles.status} role="alert">
          <span>{remoteError}</span>
          {remoteFailure && (
            <Button
              variant="ghost"
              disabled={
                saving || (remoteFailure.action === "retry" && journal.activeSpace.id !== remoteFailure.workspace)
              }
              onClick={() => void remoteMove(remoteFailure, remoteFailure.action)}
            >
              {editorText(
                remoteFailure.action === "refresh" || remoteFailure.action === "reload"
                  ? "Обновить данные"
                  : remoteFailure.action === "retry"
                    ? "Повторить"
                    : "Проверить результат",
              )}
            </Button>
          )}
        </div>
      )}
      {saveError && (
        <div className={styles.status} role="alert">
          <span>{refreshError ?? saveError}</span>
          {failed && (
            <Button variant="ghost" disabled={saving} onClick={() => void saveMove(failed)}>
              {editorText("Повторить")}
            </Button>
          )}
        </div>
      )}
      <div className={styles.calendarScroll}>
        <div ref={engine} className={styles.engine} aria-busy={s.rangeState === "pending"}>
          <FullCalendar
            controller={controller}
            plugins={plugins}
            initialDate={s.date}
            initialView={s.view}
            locale={journal.language === "ru" ? ru : undefined}
            timeZone={s.timeZone}
            firstDay={1}
            height="100%"
            headerToolbar={false}
            events={events}
            eventsHint={editorText("Встречи")}
            allDayText={editorText("Весь день")}
            timedText={editorText("Встречи по времени")}
            noEventsContent={
              s.rangeState !== "ready"
                ? ""
                : s.hidden.some((id) => s.calendars.some((c) => c.id === id)) || s.query
                  ? editorText("Нет встреч с выбранными фильтрами")
                  : editorText("В этом периоде встреч нет")
            }
            nowIndicator
            nowIndicatorSnap={false}
            nowIndicatorHeaderClass={styles.nowHeader}
            nowIndicatorLineClass={styles.nowLine}
            nowIndicatorDotClass={styles.nowDot}
            slotMinTime="00:00:00"
            slotMaxTime="24:00:00"
            scrollTime="09:00:00"
            scrollTimeReset={false}
            slotDuration="00:30:00"
            snapDuration="00:15:00"
            eventShortHeight={40}
            eventInteractive
            navLinks={false}
            editable={!saving && !refreshOnly}
            eventAllow={() => !pending.current && !refreshOnly}
            selectable={canCreate && !saving && !s.seed && !s.selectedId}
            highlightClass={styles.selection}
            selectMinDistance={6}
            selectLongPressDelay={500}
            eventLongPressDelay={600}
            unselectAuto={false}
            dayMaxEvents={3}
            datesSet={(info) => {
              const from = info.startStr.slice(0, 10),
                to = info.endStr.slice(0, 10);
              s.setPeriod((previous) => (previous?.from === from && previous.to === to ? previous : { from, to }));
              const now = new Date();
              const containsToday =
                isTimeGrid(info.view.type) && info.view.currentStart <= now && now < info.view.currentEnd;
              const previous = lastTimeGrid.current;
              if (
                containsToday &&
                (!previous?.containsToday || previous.view !== info.view.type || previous.zone !== s.timeZone)
              ) {
                info.view.calendar.scrollToTime(scrollTime(s.timeZone, now));
              }
              lastTimeGrid.current = { view: info.view.type, zone: s.timeZone, containsToday };
              const current = controller.getDate();
              if (current) s.setDate(dateKeyInTimeZone(current, s.timeZone));
            }}
            dateClick={(info) =>
              openCreate({
                start: {
                  date: parseDateKey(info.dateStr.slice(0, 10)),
                  time: info.allDay ? "09:00" : info.dateStr.slice(11, 16),
                },
                allDay: info.allDay,
                anchor: selectionPoint(info.jsEvent, info.dayEl),
              })
            }
            select={(info) => {
              if (!info.jsEvent || !engine.current) return;
              openCreate({
                start: {
                  date: parseDateKey(info.startStr.slice(0, 10)),
                  time: info.allDay ? "09:00" : info.startStr.slice(11, 16),
                },
                end: {
                  date: parseDateKey(info.endStr.slice(0, 10)),
                  time: info.allDay ? "09:30" : info.endStr.slice(11, 16),
                },
                allDay: info.allDay,
                anchor: selectionPoint(info.jsEvent, engine.current),
              });
            }}
            eventClick={(info) => {
              const event = s.events.find((e) => e.id === info.event.id);
              if (!event || s.seed || s.selectedId) return;
              const element = info.el;
              const overflow = element.closest(`.${styles.calendarPopover}`);
              moreTrigger.current = overflow?.id
                ? (engine.current?.querySelector<HTMLElement>(`[aria-controls="${CSS.escape(overflow.id)}"]`) ?? null)
                : null;
              lastEventBounds.current = element.getBoundingClientRect();
              setEventAnchor(element);
              s.openEvent(event, element);
            }}
            eventDrop={(info) => void move(info)}
            eventResize={(info) => void move(info)}
            eventColor="var(--brand)"
            eventContrastColor="var(--primary-foreground)"
            eventClass={styles.event}
            eventDidMount={(info) => {
              info.el.dataset.meetingId = info.event.id;
            }}
            columnEventAfterClass={(info) => (info.isEndResizable ? styles.resizeEnd : "")}
            rowEventAfterClass={(info) => (info.isEndResizable ? styles.resizeRowEnd : "")}
            views={calendarViewStyles}
            dayHeaderClass={(info) => `${styles.dayHeader} ${info.isToday ? styles.todayHeader : ""}`}
            dayHeaderInnerClass={styles.dayHeaderInner}
            slotHeaderClass={styles.slotHeader}
            slotHeaderInnerClass={styles.slotLabel}
            allDayHeaderInnerClass={styles.allDayLabel}
            allDayHeaderContent={() => (
              <>
                <span className="sr-only">{editorText("Весь день")}</span>
                <CalendarTimeZone value={s.timeZone} date={s.date} onChange={s.setTimeZone} />
              </>
            )}
            dayCellClass={styles.dayCell}
            dayCellTopClass={styles.dayCellTop}
            dayCellTopInnerClass={styles.dayNumber}
            dayLaneClass={styles.dayLane}
            dayLaneInnerClass={styles.dayEvents}
            slotLaneClass={styles.slotLane}
            blockEventClass={styles.blockEvent}
            blockEventInnerClass={styles.blockInner}
            columnEventInnerClass={(info) => `${styles.columnInner} ${info.isShort ? styles.shortEvent : ""}`}
            rowEventInnerClass={styles.rowInner}
            rowEventTitleClass={styles.eventTitle}
            rowEventTimeClass={styles.eventTime}
            columnEventTitleClass={styles.eventTitle}
            columnEventTimeClass={styles.eventTime}
            listItemEventClass={styles.listEvent}
            listItemEventInnerClass={styles.listInner}
            listItemEventTitleClass={styles.listTitle}
            listItemEventBeforeClass={styles.listDot}
            listItemEventTimeClass={styles.listTime}
            listDayClass={styles.listDay}
            listDayHeaderClass={styles.listHeader}
            listDayHeaderInnerClass={styles.listHeaderInner}
            listDayBodyClass={styles.listBody}
            moreLinkClass={styles.moreLink}
            moreLinkHint={() => ""}
            moreLinkContent={({ text, num }) => {
              const label = `${editorText("Показать остальные события (")}${num})`;
              return (
                <NavigationTooltip label={label} side="bottom">
                  <span className="block">
                    <span aria-hidden="true">{text}</span>
                    <span className="sr-only">{label}</span>
                  </span>
                </NavigationTooltip>
              );
            }}
            popoverClass={styles.calendarPopover}
            closeHint={editorText("Закрыть")}
            popoverCloseClass={styles.popoverClose}
            popoverCloseContent={() => <X size={16} aria-hidden="true" />}
          />
        </div>
      </div>
      <MeetingsOverlays
        onCloseCreate={closeCreate}
        returnCreateFocus={returnCreateFocus}
        onDraftRange={previewDraft}
        eventAnchor={eventAnchor}
        returnEventFocus={returnEventFocus}
      />
    </section>
  );
}
