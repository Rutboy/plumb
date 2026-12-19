import { useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, FileUp, MoreHorizontal, Plus } from "lucide-react";
import type { NameForm } from "./app";
import { CalendarInput } from "./calendar-form";
import { eventsOnDay, parseCalendar } from "./calendar-data";
import { Control, dateFormat } from "./components";
import { tFor } from "./i18n";
import { addCalendarDaysToDateKey, addCalendarMonthsToDateKey, calendarWeekday, localDateToDateKey, nextDateKey, parseDateKey } from "./lib/date";
import type { EventRecord, Language, Mutation, Snapshot } from "./model";
import { local, uuid } from "./platform";

const calendarViews = ["Day", "Week", "Month"] as const;
type CalendarView = typeof calendarViews[number];

export function Calendar({ data, language, mutate, nameForm, report, notify, openNote }: {
  data: Snapshot; language: Language; mutate(change: Mutation): Promise<void>; nameForm(form: NameForm): void;
  report(error: unknown): void; notify(message: string): void; openNote(id: string): void;
}) {
  const t = tFor(language);
  const today = localDateToDateKey(new Date());
  const [selected, setSelected] = useState(today);
  const [view, setView] = useState<CalendarView>("Month");
  const [calendarId, setCalendarId] = useState("");
  const [draft, setDraft] = useState<EventRecord>();
  const [importing, setImporting] = useState(false);
  const calendar = data.calendars.find(item => item.id === calendarId);
  const events = data.events.filter(item => !calendar || item.calendarId === calendar.id);
  const month = parseDateKey(selected.slice(0, 7) + "-01");
  const anchor = view === "Month" ? month : selected;
  const firstDay = addCalendarDaysToDateKey(anchor, -calendarWeekday(anchor));
  const cells = Array.from({ length: view === "Month" ? 42 : 7 }, (_, index) => addCalendarDaysToDateKey(firstDay, index));
  const dailyEvents = eventsOnDay(events, selected);
  const time = new Intl.DateTimeFormat(language, { timeStyle: "short" });
  const eventTime = (event: EventRecord) => event.allDay ? t("All day") : time.format(new Date(event.start));
  const periodLabel = view === "Month"
    ? dateFormat(language, month, { month: "long", year: "numeric" })
    : view === "Week"
      ? dateFormat(language, firstDay, { dateStyle: "medium" }) + " – " + dateFormat(language, cells[6], { dateStyle: "medium" })
      : dateFormat(language, selected, { dateStyle: "full" });

  function navigate(direction: number) {
    setSelected(day => view === "Month"
      ? addCalendarMonthsToDateKey(day, direction)
      : addCalendarDaysToDateKey(day, view === "Week" ? direction * 7 : direction));
  }

  function createCalendar(edit = false) {
    nameForm({
      title: edit ? "Rename calendar" : "New calendar",
      initial: edit ? calendar?.name : undefined,
      async submit(name) {
        const id = edit && calendar ? calendar.id : uuid();
        await mutate({ kind: "calendar", id, name });
        setCalendarId(id);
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
        id: uuid(), calendarId: id, title: "", start: day, end: nextDateKey(day), allDay: true,
        location: "", description: "", noteId: null, importKey: null,
      });
    } catch (error) { report(error); }
  }
  async function importEvents() {
    setImporting(true);
    try {
      const source = await local.readCalendar();
      if (!source) return;
      const destination = calendar?.id ?? data.calendars[0]?.id ?? uuid();
      let items: EventRecord[];
      try { items = parseCalendar(source, destination, t("Untitled")); }
      catch { notify(t("Could not read the calendar file")); return; }
      if (!data.calendars.some(item => item.id === destination)) await mutate({ kind: "calendar", id: destination, name: t("Calendar") });
      await mutate({ kind: "importEvents", events: items });
      notify(t("Import complete") + " · " + new Intl.NumberFormat(language).format(items.length) + ". " + t("Recurring events are included up to two years ahead."));
    } catch (error) { report(error); }
    finally { setImporting(false); }
  }
  return <section className="page">
    <h1>{t("Calendar")}</h1>
    <div className="toolbar">
      <select className="field" aria-label={t("Calendar")} value={calendar?.id ?? ""} onChange={event => setCalendarId(event.target.value)}>
        <option value="">{t("All calendars")}</option>
        {data.calendars.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
      <Control icon={Plus} tone="outline" label={t("New calendar")} onClick={() => createCalendar()} />
      {calendar && <details className="menu">
        <summary className="control icon" aria-label={calendar.name}><MoreHorizontal size={17} /></summary>
        <div className="menu-content" onClick={event => event.currentTarget.closest("details")?.removeAttribute("open")}>
          <Control label={t("Rename calendar")} onClick={() => createCalendar(true)} />
          <Control tone="danger" label={t("Delete")} onClick={() => {
            if (window.confirm(t("Delete calendar and its events?"))) void mutate({ kind: "deleteCalendar", id: calendar.id }).catch(report);
          }} />
        </div>
      </details>}
      <div className="spacer" />
      <Control icon={FileUp} tone="outline" label={t("Import ICS")} disabled={importing} onClick={() => void importEvents()} />
      <Control icon={Plus} tone="primary" label={t("New event")} onClick={() => void newEvent()} />
    </div>
    <div className="toolbar">
      <Control icon={ChevronLeft} compact label={t("Previous period")} onClick={() => navigate(-1)} />
      <Control icon={ChevronRight} compact label={t("Next period")} onClick={() => navigate(1)} />
      <h2 aria-live="polite">{periodLabel}</h2>
      <div className="spacer" />
      <Control label={t("Today")} onClick={() => setSelected(today)} />
      <select className="field" aria-label={t("Calendar view")} value={view} onChange={event => {
        const selectedView = calendarViews.find(mode => mode === event.target.value);
        if (selectedView) setView(selectedView);
      }}>
        {calendarViews.map(mode => <option key={mode} value={mode}>{t(mode)}</option>)}
      </select>
    </div>
    {view !== "Day" && <div className={view === "Week" ? "calendar calendar-week" : "calendar"}>
      {cells.slice(0, 7).map(day => <div key={day} className="weekday">{dateFormat(language, day, { weekday: "short" })}</div>)}
      {cells.map(day => {
        const dayEvents = eventsOnDay(events, day);
        return <div className={["calendar-cell", day === selected ? "selected" : "", view === "Month" && day.slice(0, 7) !== month.slice(0, 7) ? "outside" : ""].join(" ")} key={day}>
          <div className="calendar-cell-header">
            <button aria-pressed={day === selected} aria-current={day === today ? "date" : undefined} aria-label={dateFormat(language, day)} onClick={() => setSelected(day)}>{dateFormat(language, day, { day: "numeric" })}</button>
            {view === "Week" && <button aria-label={t("New event on this day") + " · " + dateFormat(language, day)}
              onClick={() => { setSelected(day); void newEvent(day); }}><Plus size={14} /></button>}
          </div>
          {(view === "Month" ? dayEvents.slice(0, 3) : dayEvents).map(event => <button className="event-chip truncate" key={event.id} title={event.title}
            onClick={() => { setSelected(day); setDraft(event); }}>
            {view === "Week" && !event.allDay ? eventTime(event) + " · " : ""}{event.title}
          </button>)}
        </div>;
      })}
    </div>}
    <section className="event-agenda">
      {view !== "Day" && <h2>{dateFormat(language, selected, { dateStyle: "full" })}</h2>}
      {dailyEvents.map(event => <button key={event.id} className="event-row" onClick={() => setDraft(event)}>
        <span className="muted">{eventTime(event)}</span><span>{event.title}</span>
      </button>)}
      {!dailyEvents.length && <p className="muted">{t("No events scheduled")}</p>}
    </section>
    {draft && <CalendarInput key={draft.id} event={draft} existing={data.events.some(event => event.id === draft.id)} language={language} data={data}
      close={() => setDraft(undefined)} mutate={mutate} report={report} openNote={id => { setDraft(undefined); openNote(id); }} />}
  </section>;
}
