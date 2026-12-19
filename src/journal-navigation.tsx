import { getISOWeek } from "date-fns";
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Control, dateFormat } from "./components";
import { tFor } from "./i18n";
import {
  addCalendarDaysToDateKey,
  addCalendarMonthsToDateKey,
  calendarDayDifference,
  calendarMonthRange,
  dateKeyToLocalDate,
  parseDateKey,
  type DateKey,
} from "./lib/date";
import { parseMarkdownTasks } from "./lib/tasks/markdown";
import type { Language, Note } from "./model";

export function SidebarSection({
  title,
  children,
  actions,
}: {
  title: string;
  children: ReactNode;
  actions?: ReactNode;
}) {
  const [expanded, setExpanded] = useState(true);
  const content = useId();
  return (
    <section className="sidebar-section">
      <div className="sidebar-section-heading">
        <h2>
          <button
            className="sidebar-section-toggle"
            type="button"
            aria-expanded={expanded}
            aria-controls={content}
            onClick={() => setExpanded((value) => !value)}
          >
            {title}
            {expanded ? <ChevronDown size={16} aria-hidden /> : <ChevronRight size={16} aria-hidden />}
          </button>
        </h2>
        {actions}
      </div>
      <div id={content} hidden={!expanded}>
        {children}
      </div>
    </section>
  );
}

const offsets = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 } as const;

export function JournalCalendar({
  month,
  selected,
  today,
  notes,
  language,
  onMonthChange,
  onDay,
  onToday,
}: {
  month: DateKey;
  selected?: DateKey;
  today: DateKey;
  notes: Note[];
  language: Language;
  onMonthChange(month: DateKey): void;
  onDay(day: DateKey): void;
  onToday(): void;
}) {
  const t = tFor(language);
  const table = useRef<HTMLTableElement>(null);
  const [focused, setFocused] = useState<DateKey>();
  const range = calendarMonthRange(month);
  const weeks = Math.round((calendarDayDifference(range.from, range.to) + 1) / 7);
  const starts = Array.from({ length: weeks }, (_, index) => addCalendarDaysToDateKey(range.from, index * 7));
  const prefix = month.slice(0, 7);
  const inRange = (value: string | undefined) => value && value >= range.from && value <= range.to;
  const tabDay = (inRange(focused) && focused) || (inRange(selected) && selected) || (inRange(today) && today) || month;
  const title = new Intl.DateTimeFormat(language, { month: "long", year: "numeric", timeZone: "UTC" })
    .formatToParts(new Date(month + "T12:00:00Z"))
    .filter((part) => part.type === "month" || part.type === "year")
    .map((part) => part.value)
    .join(" ");
  const progress = useMemo(
    () =>
      new Map(
        notes
          .filter(
            (note) =>
              note.day && note.day >= range.from && note.day <= range.to && !note.deletedAt && note.markdown.trim(),
          )
          .map((note) => {
            const tasks = parseMarkdownTasks(note.markdown).filter((task) => task.status !== "CANCELED");
            return [
              note.day!,
              { total: tasks.length, done: tasks.filter((task) => task.status === "DONE").length },
            ] as const;
          }),
      ),
    [notes, range.from, range.to],
  );
  function changeMonth(offset: number) {
    setFocused(undefined);
    onMonthChange(addCalendarMonthsToDateKey(parseDateKey(prefix + "-01"), offset));
  }
  return (
    <div className="journal-sidebar-calendar">
      <div className="journal-calendar-caption">
        <strong aria-live="polite">{title}</strong>
        <Control compact icon={ChevronLeft} label={t("Previous month")} onClick={() => changeMonth(-1)} />
        <Control compact icon={ChevronRight} label={t("Next month")} onClick={() => changeMonth(1)} />
      </div>
      <table ref={table} aria-label={t("Journal")}>
        <thead>
          <tr>
            <th scope="col" aria-label={t("Week")} />
            {Array.from({ length: 7 }, (_, index) => addCalendarDaysToDateKey(range.from, index)).map((value) => (
              <th key={value} scope="col">
                {dateFormat(language, value, { weekday: "short" })}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {starts.map((start) => (
            <tr key={start}>
              <th scope="row">{getISOWeek(dateKeyToLocalDate(start))}</th>
              {Array.from({ length: 7 }, (_, index) => addCalendarDaysToDateKey(start, index)).map((value) => {
                const entry = progress.get(value);
                const ratio = entry?.total ? entry.done / entry.total : 0;
                return (
                  <td key={value} data-outside={value.slice(0, 7) !== prefix || undefined}>
                    <button
                      type="button"
                      className="journal-calendar-day"
                      data-day={value}
                      aria-current={value === today ? "date" : undefined}
                      aria-pressed={value === selected}
                      aria-label={dateFormat(language, value)}
                      tabIndex={value === tabDay ? 0 : -1}
                      onFocus={() => setFocused(value)}
                      onClick={() => onDay(value)}
                      onKeyDown={(event) => {
                        if (!Object.hasOwn(offsets, event.key)) return;
                        event.preventDefault();
                        const offset = offsets[event.key as keyof typeof offsets];
                        if (
                          (offset < 0 && calendarDayDifference(range.from, value) < -offset) ||
                          (offset > 0 && calendarDayDifference(value, range.to) < offset)
                        )
                          return;
                        const next = addCalendarDaysToDateKey(value, offset);
                        table.current?.querySelector<HTMLButtonElement>(`[data-day="${next}"]`)?.focus();
                      }}
                    >
                      {entry?.total ? (
                        <svg
                          className="journal-calendar-progress"
                          viewBox="0 0 36 36"
                          aria-hidden
                          data-complete={ratio === 1 || undefined}
                          data-overdue={(value < today && ratio < 1) || undefined}
                        >
                          <circle cx="18" cy="18" r="16" pathLength="1" />
                          <circle cx="18" cy="18" r="16" pathLength="1" strokeDasharray={`${ratio} 1`} />
                        </svg>
                      ) : (
                        entry && <span className="journal-calendar-mark" aria-hidden />
                      )}
                      <span>{dateFormat(language, value, { day: "numeric" })}</span>
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {today.slice(0, 7) !== prefix && (
        <div className="journal-calendar-today">
          <Control label={t("Today")} onClick={onToday} />
        </div>
      )}
    </div>
  );
}
