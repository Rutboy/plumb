import { getLanguage } from "@/i18n";
import { format } from "date-fns";
import { ru } from "date-fns/locale";
import { dateKeySchema, dateKeyToLocalDate, isoWeekRange, monthRange, type DateKey } from "@/lib/date";

export type JournalView =
  | { kind: "day"; date: DateKey }
  | { kind: "week"; from: DateKey; to: DateKey; title: string }
  | { kind: "month"; from: DateKey; to: DateKey; title: string };

export function dayJournalView(value: string): JournalView | null {
  const parsed = dateKeySchema.safeParse(value);
  return parsed.success ? { kind: "day", date: parsed.data } : null;
}

export function monthJournalView(value: string): JournalView | null {
  const match = value.match(/^(\d{4})-(\d{2})$/);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, 1);
  if (date.getFullYear() !== Number(match[1]) || date.getMonth() !== Number(match[2]) - 1) return null;
  return {
    kind: "month",
    ...monthRange(date),
    title: format(date, "LLLL yyyy", { locale: getLanguage() === "ru" ? ru : undefined }),
  };
}

export function weekJournalView(isoYearValue: string, weekValue: string): JournalView | null {
  if (!/^\d{4}$/.test(isoYearValue) || !/^\d{1,2}$/.test(weekValue)) return null;
  let range: ReturnType<typeof isoWeekRange>;
  try {
    range = isoWeekRange(Number(isoYearValue), Number(weekValue));
  } catch {
    return null;
  }
  return {
    kind: "week",
    ...range,
    title: `${format(dateKeyToLocalDate(range.from), "d MMMM", { locale: getLanguage() === "ru" ? ru : undefined })} — ${format(dateKeyToLocalDate(range.to), "d MMMM yyyy", { locale: getLanguage() === "ru" ? ru : undefined })}`,
  };
}

export function journalViewFromPathname(pathname: string): JournalView | null {
  const dayMatch = pathname.match(/^\/day\/([^/]+)\/?$/);
  if (dayMatch) return dayJournalView(dayMatch[1]);
  const monthMatch = pathname.match(/^\/month\/([^/]+)\/?$/);
  if (monthMatch) return monthJournalView(monthMatch[1]);
  const weekMatch = pathname.match(/^\/week\/([^/]+)\/([^/]+)\/?$/);
  if (weekMatch) return weekJournalView(weekMatch[1], weekMatch[2]);
  return null;
}
