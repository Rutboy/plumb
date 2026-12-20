import { differenceInCalendarDays } from "date-fns";
import { parse as parseRussianDate } from "chrono-node/ru";
import { dateKeyToLocalDate, localDateToDateKey, type DateKey } from "@/lib/date";
import { resolveInternalNoteLink } from "@/lib/internal-note-links";

export interface DateMention {
  from: number;
  to: number;
  text: string;
  date: DateKey;
  href: string;
}

const URL_PATTERN = /(?:https?:\/\/|www\.|\/)\S+|\b\S+@\S+\.\S+/giu;

function validLocalDate(year: number, month: number, day: number): Date | null {
  const candidate = new Date(year, month - 1, day);
  return candidate.getFullYear() === year && candidate.getMonth() === month - 1 && candidate.getDate() === day
    ? candidate
    : null;
}

function nearestDateWithoutYear(reference: Date, month: number, day: number): Date | null {
  const referenceYear = reference.getFullYear();
  const candidates = Array.from({ length: 9 }, (_, index) => referenceYear + index - 4)
    .map((year) => validLocalDate(year, month, day))
    .filter((date): date is Date => date !== null);

  return candidates.reduce<Date | null>((nearest, candidate) => {
    if (!nearest) return candidate;
    const candidateDistance = Math.abs(differenceInCalendarDays(candidate, reference));
    const nearestDistance = Math.abs(differenceInCalendarDays(nearest, reference));
    return candidateDistance < nearestDistance ? candidate : nearest;
  }, null);
}

function overlapsUrl(text: string, from: number, to: number): boolean {
  URL_PATTERN.lastIndex = 0;
  for (const match of text.matchAll(URL_PATTERN)) {
    const urlFrom = match.index;
    const urlTo = urlFrom + match[0].length;
    if (from < urlTo && to > urlFrom) return true;
  }
  return false;
}

export function findDateMentions(text: string, referenceDate: DateKey): DateMention[] {
  const reference = dateKeyToLocalDate(referenceDate);
  const parsedResults = parseRussianDate(text, reference);
  const seenImplicitDates = new Set(parsedResults.map((result) => `${result.index}:${result.text}`));

  // Chrono deliberately rejects an implicit 29 February when the reference
  // year is not leap. Retry nearby calendar years only for year-less absolute
  // results; relative expressions keep the real note reference above.
  if (/\b29\s+феврал/iu.test(text)) {
    for (let offset = -4; offset <= 4; offset += 1) {
      if (offset === 0) continue;
      const alternateReference = new Date(
        reference.getFullYear() + offset,
        reference.getMonth(),
        Math.min(reference.getDate(), 28),
      );
      for (const result of parseRussianDate(text, alternateReference)) {
        const key = `${result.index}:${result.text}`;
        if (result.start.isCertain("year") || seenImplicitDates.has(key)) continue;
        seenImplicitDates.add(key);
        parsedResults.push(result);
      }
    }
  }
  parsedResults.sort((left, right) => left.index - right.index);

  return parsedResults.flatMap((result): DateMention[] => {
    const leadingWhitespace = result.text.length - result.text.trimStart().length;
    const trimmedText = result.text.trim();
    const from = result.index + leadingWhitespace;
    const to = from + trimmedText.length;
    if (overlapsUrl(text, from, to)) return [];

    let resolved = result.start.date();
    if (!result.start.isCertain("year")) {
      const month = result.start.get("month");
      const day = result.start.get("day");
      if (!month || !day) return [];
      const nearest = nearestDateWithoutYear(reference, month, day);
      if (!nearest) return [];
      resolved = nearest;
    }

    let date: DateKey;
    try {
      date = localDateToDateKey(resolved);
    } catch {
      return [];
    }
    if (date === referenceDate) return [];

    return [{ from, to, text: trimmedText, date, href: `/day/${date}` }];
  });
}

export function normalizeDayHref(value: string, origin?: string): { date: DateKey; href: string } | null {
  const link = resolveInternalNoteLink(value, origin);
  return link?.kind === "journal" ? { date: link.date, href: link.href } : null;
}
