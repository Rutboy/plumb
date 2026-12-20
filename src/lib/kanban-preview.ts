import { findHashtags } from "@/lib/hashtags";
import { findMentions } from "@/lib/mentions";
import { createRegularNotePreview, REGULAR_NOTE_PREVIEW_MAX_LENGTH } from "@/lib/regular-note-content";

function omitRanges(text: string, ranges: Array<{ from: number; to: number }>, compact = true): string {
  let cursor = 0;
  let result = "";
  for (const range of ranges.sort((left, right) => left.from - right.from || right.to - left.to)) {
    if (range.from < cursor) continue;
    result += text.slice(cursor, range.from) + " ";
    cursor = range.to;
  }
  result += text.slice(cursor);
  return compact
    ? result
        .replace(/\s+/g, " ")
        .replace(/\s+([.,;:!?])/g, "$1")
        .trim()
        .replace(/^[,;:]+\s*/, "")
    : result;
}

/** Remove actual Markdown symbols before formatting and truncation. */
export function createKanbanPreview(markdown: string, maxLength = REGULAR_NOTE_PREVIEW_MAX_LENGTH): string {
  if (!/[#@]/.test(markdown)) return createRegularNotePreview(markdown, maxLength);
  const preview = createRegularNotePreview(
    omitRanges(markdown, [...findHashtags(markdown), ...findMentions(markdown)], false),
    maxLength,
  )
    .replace(/\s+([.,;:!?])/g, "$1")
    .replace(/^[,;:]+\s*/, "");
  return /^[\s.,;:!?…()[\]{}\-–—/|]*$/.test(preview) ? "" : preview;
}

/** Clean already indexed/older plain snippets using their full symbol spellings. */
export function cleanKanbanPreview(preview: string, labels: readonly string[]): string {
  if (!labels.length || !/[#@]/.test(preview)) return preview;
  const text = preview.normalize("NFC");
  const normalized = text.toLocaleLowerCase("ru-RU");
  // The plain-text projection replaces underscores with spaces; use the same
  // projection for full labels rather than leaving a surname/tag segment behind.
  const spellings = labels.map((label) =>
    createRegularNotePreview(label, Infinity).normalize("NFC").toLocaleLowerCase("ru-RU"),
  );
  const occurrences = [...findHashtags(text), ...findMentions(text)];
  const ranges = occurrences.flatMap((occurrence) => {
    let to = -1;
    const normalizedFrom = text.slice(0, occurrence.from).toLocaleLowerCase("ru-RU").length;
    for (const spelling of spellings) {
      if (normalized.startsWith(spelling, normalizedFrom)) {
        let end = occurrence.from;
        while (
          end < text.length &&
          text.slice(0, end).toLocaleLowerCase("ru-RU").length < normalizedFrom + spelling.length
        )
          end += 1;
        if (
          text.slice(0, end).toLocaleLowerCase("ru-RU").length === normalizedFrom + spelling.length &&
          !/[\p{L}\p{N}\p{M}_/-]/u.test(text[end] ?? "")
        )
          to = Math.max(to, end);
      } else if (text.endsWith("…") && spelling.startsWith(normalized.slice(normalizedFrom, -1))) {
        to = text.length;
      }
    }
    return to < 0 ? [] : [{ from: occurrence.from, to }];
  });
  const result = omitRanges(text, ranges);
  return ranges.length && /^[\s.,;:!?…()[\]{}\-–—/|]*$/.test(result) ? "" : result;
}
