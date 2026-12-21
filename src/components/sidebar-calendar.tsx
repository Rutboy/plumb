import { getLanguage } from "@/i18n";

import { editorText } from "@/i18n";
import { createContext, useContext, useMemo } from "react";
import { Link } from "@/navigation";
import {
  DayButton,
  DayPicker,
  type CaptionLabelProps,
  type DayButtonProps,
  type WeekNumberProps,
} from "react-day-picker";
import { ru } from "react-day-picker/locale";
import { format, getISOWeekYear } from "date-fns";
import { ru as dateFnsRu } from "date-fns/locale";
import { ChevronRight, Trash2 } from "lucide-react";
import { CalendarChevron } from "@/components/journal-date-picker";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu";
import { dateKeyToLocalDate, localDateToDateKey, type DateKey } from "@/lib/date";
import { getChecklistProgress } from "@/lib/checklist-progress";
import type { NoteViewEntry } from "@/lib/client/notes-view";

type SidebarCalendarProps = {
  month: Date;
  onMonthChange(date: Date): void;
  selected?: DateKey;
  notes: NoteViewEntry[];
  routePrefix?: string;
  today?: Date;
  canDelete?: boolean;
  onSelect(date: Date): void;
  onToday(): void;
  onReselect?(): void;
  onNavigate?(): void;
  onDeleteDate(date: DateKey): void;
  onOpenWeek?(date: Date, week: number): void;
  onOpenMonth?(date: Date): void;
};
type CalendarContextValue = Pick<
  SidebarCalendarProps,
  "month" | "onNavigate" | "onOpenWeek" | "onOpenMonth" | "onDeleteDate"
> & {
  routePrefix: string;
  canDelete: boolean;
  todayKey: DateKey;
  noteDates: Set<DateKey>;
  progressByDate: Map<DateKey, NonNullable<ReturnType<typeof getChecklistProgress>>>;
};
const CalendarContext = createContext<CalendarContextValue | null>(null);

// Component types stay stable while their navigation/progress context changes.
// Defining these inside SidebarCalendar remounted every date on autosave updates.
function WeekNumber({ week, ...props }: WeekNumberProps) {
  const { routePrefix, onOpenWeek, onNavigate } = useContext(CalendarContext)!;
  const date = week.days[0].date;
  return (
    <th {...props}>
      <Link
        href={`${routePrefix}/week/${getISOWeekYear(date)}/${week.weekNumber}`}
        className="week-link"
        aria-label={`${editorText("Открыть неделю")} ${week.weekNumber}`}
        onClick={(event) => {
          if (onOpenWeek) {
            event.preventDefault();
            onOpenWeek(date, week.weekNumber);
          } else onNavigate?.();
        }}
      >
        {week.weekNumber}
      </Link>
    </th>
  );
}
function CalendarDayButton(props: DayButtonProps) {
  const { progressByDate, todayKey, noteDates, canDelete, onDeleteDate } = useContext(CalendarContext)!;
  const date = localDateToDateKey(props.day.date);
  const progress = progressByDate.get(date);
  const progressState =
    progress?.completed === progress?.total ? "completed" : date < todayKey ? "past-incomplete" : "active-incomplete";
  return (
    <ContextMenu>
      <ContextMenuTrigger className="contents" disabled={!noteDates.has(date) || !canDelete}>
        <DayButton
          {...props}
          aria-label={
            progress
              ? `${props["aria-label"]}${editorText(", выполнено")} ${progress.completed} ${editorText("из")} ${progress.total}`
              : props["aria-label"]
          }
          data-checklist-progress={progress ? `${progress.completed}/${progress.total}` : undefined}
          data-checklist-state={progress ? progressState : undefined}
          style={
            progress ? ({ ...props.style, "--checklist-ratio": progress.ratio } as React.CSSProperties) : props.style
          }
        >
          {progress && (
            <svg className="checklist-progress-ring" viewBox="0 0 36 36" aria-hidden="true">
              <circle className="checklist-progress-track" cx="18" cy="18" r="16" pathLength="1" />
              <circle className="checklist-progress-value" cx="18" cy="18" r="16" pathLength="1" />
            </svg>
          )}
          <span className="calendar-day-number">{props.children}</span>
        </DayButton>
      </ContextMenuTrigger>
      <ContextMenuContent className="min-w-44" collisionPadding={8}>
        <ContextMenuItem variant="destructive" onSelect={() => onDeleteDate(date)}>
          <Trash2 size={16} aria-hidden="true" />
          {editorText("Удалить заметку")}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
function CalendarCaptionLabel({ children }: CaptionLabelProps) {
  const { routePrefix, month, onOpenMonth, onNavigate } = useContext(CalendarContext)!;
  return (
    <Link
      href={`${routePrefix}/month/${format(month, "yyyy-MM")}`}
      className="sidebar-month-title month-link"
      aria-label={`${editorText("Открыть записи за")} ${format(month, "LLLL yyyy", { locale: getLanguage() === "ru" ? dateFnsRu : undefined })}`}
      onClick={(event) => {
        if (onOpenMonth) {
          event.preventDefault();
          onOpenMonth(month);
        } else onNavigate?.();
      }}
    >
      {children}
      <ChevronRight className="month-link-icon" size={16} aria-hidden="true" />
    </Link>
  );
}
const calendarComponents = {
  Chevron: CalendarChevron,
  DayButton: CalendarDayButton,
  WeekNumber,
  CaptionLabel: CalendarCaptionLabel,
};

// Canonical sidebar calendar. Its consumers own navigation and note mutations.
export function SidebarCalendar({
  month,
  onMonthChange,
  selected,
  notes,
  routePrefix = "",
  today = new Date(),
  canDelete = true,
  onSelect,
  onReselect,
  onToday,
  onNavigate,
  onDeleteDate,
  onOpenWeek,
  onOpenMonth,
}: SidebarCalendarProps) {
  const todayKey = localDateToDateKey(today);
  const progressByDate = useMemo(
    () =>
      new Map(
        notes.flatMap((note) => {
          const progress = getChecklistProgress(note.content);
          return progress ? [[note.date, progress] as const] : [];
        }),
      ),
    [notes],
  );
  const noteDates = useMemo(() => new Set(notes.map((note) => note.date)), [notes]);
  const modifiers = useMemo(
    () => ({
      hasNote: (date: Date) => {
        const day = localDateToDateKey(date);
        return noteDates.has(day) && !progressByDate.has(day);
      },
      hasChecklist: (date: Date) => progressByDate.has(localDateToDateKey(date)),
    }),
    [noteDates, progressByDate],
  );
  return (
    <CalendarContext.Provider
      key={`${routePrefix}:${canDelete}`}
      value={{
        month,
        routePrefix,
        onNavigate,
        onOpenWeek,
        onOpenMonth,
        onDeleteDate,
        canDelete,
        todayKey,
        noteDates,
        progressByDate,
      }}
    >
      <div className="calendar-navigation">
        <DayPicker
          mode="single"
          month={month}
          onMonthChange={onMonthChange}
          today={today}
          selected={selected ? dateKeyToLocalDate(selected) : undefined}
          onSelect={(date) => {
            if (date) onSelect(date);
            else onReselect?.();
          }}
          weekStartsOn={1}
          ISOWeek
          showWeekNumber
          showOutsideDays
          locale={getLanguage() === "ru" ? ru : undefined}
          modifiers={modifiers}
          modifiersClassNames={{ hasNote: "has-note", hasChecklist: "has-checklist" }}
          components={calendarComponents}
        />
        {(month.getFullYear() !== today.getFullYear() || month.getMonth() !== today.getMonth()) && (
          <div className="calendar-today-row">
            <Button type="button" variant="ghost" size="default" className="calendar-today-button" onClick={onToday}>
              {editorText("Сегодня")}
            </Button>
          </div>
        )}
      </div>
    </CalendarContext.Provider>
  );
}
