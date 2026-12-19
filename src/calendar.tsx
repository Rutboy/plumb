import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import {
  ArrowUpRight,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  FileUp,
  MoreHorizontal,
  PanelLeft,
  Plus,
} from "lucide-react";
import type { NameForm } from "./app";
import { CalendarInput } from "./calendar-form";
import { eventsOnDay, parseCalendar } from "./calendar-data";
import { Control, dateFormat } from "./components";
import { tFor } from "./i18n";
import {
  addCalendarDaysToDateKey,
  addCalendarMonthsToDateKey,
  calendarWeekday,
  localDateToDateKey,
  nextDateKey,
  parseDateKey,
  type DateKey,
} from "./lib/date";
import type { EventRecord, Language, Mutation, Snapshot } from "./model";
import { local, uuid } from "./platform";
import "./meetings.css";

const calendarViews = ["Day", "Week", "Month"] as const;
type CalendarView = (typeof calendarViews)[number];

const HOUR_HEIGHT = 64;

function monthDays(month: DateKey) {
  const first = addCalendarDaysToDateKey(month, -calendarWeekday(month));
  return Array.from({ length: 42 }, (_, index) => addCalendarDaysToDateKey(first, index));
}

function eventPosition(event: EventRecord, day: DateKey) {
  const start = new Date(event.start),
    end = new Date(event.end);
  const minute = (date: Date) => 60 * date.getHours() + date.getMinutes();
  const from = localDateToDateKey(start) < day ? 0 : minute(start);
  const to = localDateToDateKey(end) > day ? 1440 : minute(end);
  return { top: (from / 60) * HOUR_HEIGHT, height: Math.max(24, ((to - from) / 60) * HOUR_HEIGHT) };
}

function timedEvents(events: EventRecord[], day: DateKey) {
  const positions = events
    .filter((event) => !event.allDay)
    .map((event) => ({ event, ...eventPosition(event, day) }))
    .sort((left, right) => left.top - right.top);
  const ends: number[] = [];
  const arranged = positions.map((item) => {
    const available = ends.findIndex((end) => end <= item.top);
    const lane = available === -1 ? ends.length : available;
    ends[lane] = item.top + item.height;
    return { ...item, lane };
  });
  return arranged.map((item) => ({ ...item, width: 100 / ends.length }));
}

export function Calendar({
  data,
  language,
  mutate,
  nameForm,
  report,
  notify,
  openNote,
  sidebar = true,
  toggleSidebar,
  openJournalDay,
  workspacePicker,
  initialDay,
  startEvent,
}: {
  data: Snapshot;
  language: Language;
  mutate(change: Mutation): Promise<void>;
  nameForm(form: NameForm): void;
  report(error: unknown): void;
  notify(message: string): void;
  openNote(id: string): void;
  sidebar?: boolean;
  toggleSidebar?: () => void;
  openJournalDay?: (day: string) => void;
  workspacePicker?: ReactNode;
  initialDay?: string;
  startEvent?: boolean;
}) {
  const t = tFor(language);
  const today = localDateToDateKey(new Date());
  const [selected, setSelected] = useState(() => (initialDay ? parseDateKey(initialDay) : today));
  const [view, setView] = useState<CalendarView>(() =>
    initialDay ? "Day" : window.innerWidth > 1000 ? "Week" : "Month",
  );
  const [hiddenCalendars, setHiddenCalendars] = useState<string[]>([]);
  const [pickerOffset, setPickerOffset] = useState(0);
  const [draft, setDraft] = useState<EventRecord>();
  const [importing, setImporting] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const openedInitialEvent = useRef(false);
  const visibleCalendars = data.calendars.filter((item) => !hiddenCalendars.includes(item.id));
  const calendar = visibleCalendars.length === 1 ? visibleCalendars[0] : undefined;
  const events = data.events.filter((item) => !hiddenCalendars.includes(item.calendarId));
  const month = parseDateKey(selected.slice(0, 7) + "-01");
  const pickerMonth = addCalendarMonthsToDateKey(month, pickerOffset);
  const pickerDays = monthDays(pickerMonth);
  const firstDay = addCalendarDaysToDateKey(selected, -calendarWeekday(selected));
  const week = Array.from({ length: 7 }, (_, index) => addCalendarDaysToDateKey(firstDay, index));
  const cells = view === "Month" ? monthDays(month) : view === "Week" ? week : [selected];
  const dailyEvents = eventsOnDay(events, selected);
  const time = new Intl.DateTimeFormat(language, { timeStyle: "short" });
  const eventTime = (event: EventRecord) => (event.allDay ? t("All day") : time.format(new Date(event.start)));
  const periodLabel =
    view === "Month"
      ? dateFormat(language, month, { month: "long", year: "numeric" })
      : view === "Week"
        ? new Intl.DateTimeFormat(language, {
            day: "numeric",
            month: "long",
            year: "numeric",
            timeZone: "UTC",
          }).formatRange(new Date(firstDay + "T12:00Z"), new Date(week[6] + "T12:00Z"))
        : dateFormat(language, selected, { dateStyle: "full" });

  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 8 * HOUR_HEIGHT;
  }, [view]);

  function chooseDay(day: DateKey) {
    setPickerOffset(0);
    setSelected(day);
  }

  function navigate(direction: number) {
    setPickerOffset(0);
    setSelected((day) =>
      view === "Month"
        ? addCalendarMonthsToDateKey(day, direction)
        : addCalendarDaysToDateKey(day, view === "Week" ? direction * 7 : direction),
    );
  }

  function editCalendar(item?: Snapshot["calendars"][number]) {
    nameForm({
      title: item ? "Rename calendar" : "New calendar",
      initial: item?.name,
      async submit(name) {
        await mutate({ kind: "calendar", id: item?.id ?? uuid(), name });
      },
    });
  }
  async function getCalendar() {
    if (calendar) return calendar.id;
    if (data.calendars[0]) return data.calendars[0].id;
    const id = uuid();
    await mutate({ kind: "calendar", id, name: t("Calendar") });
    return id;
  }
  async function newEvent(day = selected) {
    try {
      const id = await getCalendar();
      setDraft({
        id: uuid(),
        calendarId: id,
        title: "",
        start: day,
        end: nextDateKey(day),
        allDay: true,
        location: "",
        description: "",
        noteId: null,
        importKey: null,
      });
    } catch (error) {
      report(error);
    }
  }
  useEffect(() => {
    if (startEvent && !openedInitialEvent.current) {
      openedInitialEvent.current = true;
      void newEvent();
    }
  }, [startEvent]);
  async function importEvents() {
    setImporting(true);
    try {
      const source = await local.readCalendar();
      if (!source) return;
      const destination = calendar?.id ?? data.calendars[0]?.id ?? uuid();
      let items: EventRecord[];
      try {
        items = parseCalendar(source, destination, t("Untitled"));
      } catch {
        notify(t("Could not read the calendar file"));
        return;
      }
      if (!data.calendars.some((item) => item.id === destination))
        await mutate({ kind: "calendar", id: destination, name: t("Calendar") });
      await mutate({ kind: "importEvents", events: items });
      notify(
        t("Import complete") +
          " · " +
          new Intl.NumberFormat(language).format(items.length) +
          ". " +
          t("Recurring events are included up to two years ahead."),
      );
    } catch (error) {
      report(error);
    } finally {
      setImporting(false);
    }
  }
  const myCalendars = language === "ru" ? "Мои календари" : "My calendars";
  const newMeeting = language === "ru" ? "Новая встреча" : "New meeting";
  const eventsByDay = cells.map((day) => eventsOnDay(events, day));
  const hours = Array.from({ length: 24 }, (_, hour) => hour);
  const number = new Intl.NumberFormat(language, { minimumIntegerDigits: 2 });
  return (
    <section className="meeting-layout" aria-label={t("Meetings")}>
      {sidebar && (
        <aside className="meeting-context" aria-label={t("Meetings")}>
          <header className="meeting-context-header">
            <h1>{t("Meetings")}</h1>
            {workspacePicker}
            {toggleSidebar && <Control icon={PanelLeft} compact label={t("Toggle sidebar")} onClick={toggleSidebar} />}
          </header>
          <div className="meeting-context-scroll">
            <section>
              <h2 className="meeting-context-label">{t("Calendar")}</h2>
              <div className="meeting-month-nav">
                <strong aria-live="polite">
                  {dateFormat(language, pickerMonth, { month: "long", year: "numeric" })}
                </strong>
                <Control
                  icon={ChevronLeft}
                  compact
                  label={t("Previous month")}
                  onClick={() => setPickerOffset((offset) => offset - 1)}
                />
                <Control
                  icon={ChevronRight}
                  compact
                  label={t("Next month")}
                  onClick={() => setPickerOffset((offset) => offset + 1)}
                />
              </div>
              <div className="meeting-mini-month">
                {pickerDays.slice(0, 7).map((day) => (
                  <span key={day}>{dateFormat(language, day, { weekday: "short" })}</span>
                ))}
                {pickerDays.map((day) => (
                  <button
                    key={day}
                    type="button"
                    className={day.slice(0, 7) === pickerMonth.slice(0, 7) ? undefined : "outside"}
                    aria-current={day === today ? "date" : undefined}
                    aria-pressed={day === selected}
                    aria-label={dateFormat(language, day)}
                    onClick={() => chooseDay(day)}
                  >
                    {dateFormat(language, day, { day: "numeric" })}
                  </button>
                ))}
              </div>
            </section>
            <section>
              <div className="meeting-context-label meeting-calendar-heading">
                <h2>{myCalendars}</h2>
                <Control
                  icon={FileUp}
                  compact
                  label={t("Import ICS")}
                  disabled={importing}
                  onClick={() => void importEvents()}
                />
                <Control icon={Plus} compact label={t("New calendar")} onClick={() => editCalendar()} />
              </div>
              {data.calendars.map((item) => (
                <div className="meeting-calendar-row" key={item.id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={!hiddenCalendars.includes(item.id)}
                      onChange={(event) => {
                        const checked = event.target.checked;
                        setHiddenCalendars((items) =>
                          checked ? items.filter((id) => id !== item.id) : [...items, item.id],
                        );
                      }}
                    />
                    <span>{item.name}</span>
                  </label>
                  <details className="menu">
                    <summary className="control icon" aria-label={item.name}>
                      <MoreHorizontal size={16} />
                    </summary>
                    <div
                      className="menu-content"
                      onClick={(event) => event.currentTarget.closest("details")?.removeAttribute("open")}
                    >
                      <Control label={t("Rename calendar")} onClick={() => editCalendar(item)} />
                      <Control
                        tone="danger"
                        label={t("Delete")}
                        onClick={() => {
                          if (window.confirm(t("Delete calendar and its events?")))
                            void mutate({ kind: "deleteCalendar", id: item.id }).catch(report);
                        }}
                      />
                    </div>
                  </details>
                </div>
              ))}
            </section>
          </div>
          {openJournalDay && (
            <Control icon={BookOpen} className="meeting-journal-link" onClick={() => openJournalDay(selected)}>
              <span>
                <strong>{t("Journal")}</strong>
                <small>{dateFormat(language, selected)}</small>
              </span>
              <ArrowUpRight size={16} />
            </Control>
          )}
        </aside>
      )}
      <div className="meeting-workspace">
        <header className="meeting-toolbar">
          {!sidebar && toggleSidebar && (
            <Control icon={PanelLeft} compact label={t("Toggle sidebar")} onClick={toggleSidebar} />
          )}
          <h2 aria-live="polite">{periodLabel}</h2>
          <div className="meeting-toolbar-actions">
            <Control tone="outline" label={t("Today")} onClick={() => chooseDay(today)} />
            <Control icon={ChevronLeft} compact label={t("Previous period")} onClick={() => navigate(-1)} />
            <Control icon={ChevronRight} compact label={t("Next period")} onClick={() => navigate(1)} />
            <select
              className="field"
              aria-label={t("Calendar view")}
              value={view}
              onChange={(event) => {
                const selectedView = calendarViews.find((mode) => mode === event.target.value);
                if (selectedView) setView(selectedView);
              }}
            >
              {calendarViews.map((mode) => (
                <option key={mode} value={mode}>
                  {t(mode)}
                </option>
              ))}
            </select>
            <Control icon={Plus} tone="primary" label={newMeeting} onClick={() => void newEvent()} />
          </div>
        </header>
        <div className="meeting-calendar-scroll" ref={scroller}>
          {view === "Month" && (
            <div className="calendar meeting-calendar-month">
              {cells.slice(0, 7).map((day) => (
                <div key={day} className="weekday">
                  {dateFormat(language, day, { weekday: "short" })}
                </div>
              ))}
              {cells.map((day) => {
                const dayEvents = eventsOnDay(events, day);
                return (
                  <div
                    className={[
                      "calendar-cell",
                      day === selected ? "selected" : "",
                      view === "Month" && day.slice(0, 7) !== month.slice(0, 7) ? "outside" : "",
                    ].join(" ")}
                    key={day}
                  >
                    <div className="calendar-cell-header">
                      <button
                        aria-pressed={day === selected}
                        aria-current={day === today ? "date" : undefined}
                        aria-label={dateFormat(language, day)}
                        onClick={() => chooseDay(day)}
                      >
                        {dateFormat(language, day, { day: "numeric" })}
                      </button>
                    </div>
                    {dayEvents.slice(0, 3).map((event) => (
                      <button
                        className="event-chip truncate"
                        key={event.id}
                        title={event.title}
                        onClick={() => {
                          chooseDay(day);
                          setDraft(event);
                        }}
                      >
                        {!event.allDay && <span>{eventTime(event)} · </span>}
                        {event.title}
                      </button>
                    ))}
                  </div>
                );
              })}
            </div>
          )}
          {view !== "Month" && (
            <div
              className={view === "Week" ? "meeting-timetable calendar-week" : "meeting-timetable"}
              style={
                {
                  "--meeting-columns": `56px repeat(${cells.length}, minmax(0, 1fr))`,
                  "--meeting-hour": `${HOUR_HEIGHT}px`,
                } as CSSProperties
              }
            >
              <div className="meeting-timetable-heading">
                <span />
                {cells.map((day) => (
                  <button
                    type="button"
                    key={day}
                    aria-pressed={day === selected}
                    aria-current={day === today ? "date" : undefined}
                    aria-label={dateFormat(language, day)}
                    onClick={() => chooseDay(day)}
                  >
                    {dateFormat(language, day, { weekday: "short", day: "numeric" })}
                  </button>
                ))}
                <span className="meeting-all-day-label">{t("All day")}</span>
                {cells.map((day, index) => (
                  <div key={day} className="meeting-all-day-cell">
                    {eventsByDay[index]
                      .filter((event) => event.allDay)
                      .map((event) => (
                        <button
                          type="button"
                          className="event-chip truncate"
                          key={event.id}
                          onClick={() => {
                            chooseDay(day);
                            setDraft(event);
                          }}
                        >
                          {event.title}
                        </button>
                      ))}
                    <Control
                      icon={Plus}
                      compact
                      label={t("New event on this day") + " · " + dateFormat(language, day)}
                      onClick={() => {
                        chooseDay(day);
                        void newEvent(day);
                      }}
                    />
                  </div>
                ))}
              </div>
              <div className="meeting-hours" aria-hidden="true">
                {hours.map((hour) => (
                  <span key={hour}>{number.format(hour)}</span>
                ))}
              </div>
              {cells.map((day, index) => (
                <div key={day} className="calendar-cell meeting-time-column">
                  {timedEvents(eventsByDay[index], day).map(({ event, top, height, lane, width }) => (
                    <button
                      type="button"
                      key={event.id}
                      className="event-chip meeting-timed-event"
                      style={{ top, height, left: `${lane * width}%`, width: `${width}%` }}
                      onClick={() => {
                        chooseDay(day);
                        setDraft(event);
                      }}
                    >
                      <span>
                        {eventTime(event)} – {time.format(new Date(event.end))}
                      </span>
                      <strong className="truncate">{event.title}</strong>
                    </button>
                  ))}
                </div>
              ))}
            </div>
          )}
          <section className="event-agenda">
            {view !== "Day" && <h2>{dateFormat(language, selected, { dateStyle: "full" })}</h2>}
            {dailyEvents.map((event) => (
              <button key={event.id} className="event-row" onClick={() => setDraft(event)}>
                <span className="muted">{eventTime(event)}</span>
                <span>{event.title}</span>
              </button>
            ))}
            {!dailyEvents.length && <p className="muted">{t("No events scheduled")}</p>}
          </section>
        </div>
      </div>
      {draft && (
        <CalendarInput
          key={draft.id}
          event={draft}
          existing={data.events.some((event) => event.id === draft.id)}
          language={language}
          data={data}
          close={() => setDraft(undefined)}
          mutate={mutate}
          report={report}
          openNote={(id) => {
            setDraft(undefined);
            openNote(id);
          }}
        />
      )}
    </section>
  );
}
