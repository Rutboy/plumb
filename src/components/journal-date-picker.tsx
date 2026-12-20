import { getLanguage } from "@/i18n";

import { editorText } from "@/i18n";
import { DayButton, DayPicker, type ChevronProps } from "react-day-picker";
import { ru } from "react-day-picker/locale";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp } from "lucide-react";

export function CalendarChevron({ orientation, className, style, disabled }: ChevronProps) {
  const Icon =
    orientation === "up"
      ? ChevronUp
      : orientation === "down"
        ? ChevronDown
        : orientation === "right"
          ? ChevronRight
          : ChevronLeft;
  return (
    <Icon
      size={20}
      className={className}
      aria-hidden="true"
      style={{ ...style, opacity: disabled ? 0.45 : undefined }}
    />
  );
}

/** Sidebar geometry and day states, without Journal markers or navigation. */
export function JournalDatePicker(props: React.ComponentProps<typeof DayPicker>) {
  return (
    <div className="task-date-calendar">
      <DayPicker
        locale={getLanguage() === "ru" ? ru : undefined}
        weekStartsOn={1}
        ISOWeek
        showOutsideDays
        labels={{ labelNext: () => editorText("Следующий месяц"), labelPrevious: () => editorText("Предыдущий месяц") }}
        components={{
          Chevron: CalendarChevron,
          DayButton: (day) => (
            <DayButton {...day}>
              <span className="calendar-day-number">{day.children}</span>
            </DayButton>
          ),
        }}
        {...props}
      />
    </div>
  );
}
