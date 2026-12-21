import { dateKeySchema, type DateKey } from "@/lib/date";
import { ignoredMarkdownCharacters, isMarkdownEscaped } from "@/lib/markdown-symbols";
import { decodeTableWikiBody, markdownStructure } from "@/lib/markdown-structure";

export interface WikiLinkOccurrence {
  ordinal: number;
  from: number;
  to: number;
  target: string;
  alias: string | null;
  raw: string;
  date: DateKey | null;
  targetFrom: number;
  targetTo: number;
  inTable?: true;
}

export function normalizeWikiLinkTarget(value: string): string {
  return value.normalize("NFC").trim().toLocaleLowerCase("ru-RU");
}

export function formatWikiLink(target: string, alias?: string | null, inTable = false): string {
  const escaped = (value: string) => value.replace(/[\\|\[\]]/g, "\\$&");
  const raw = `[[${escaped(target)}${alias ? `|${escaped(alias)}` : ""}]]`;
  return inTable ? raw.replace(/\\/g, "\\\\").replace(/\|/g, "\\|") : raw;
}

export function findWikiLinks(markdown: string, options?: { inTable?: boolean }): WikiLinkOccurrence[] {
  if (!markdown.includes("[[")) return [];
  const ignored = ignoredMarkdownCharacters(markdown);
  const structure = markdownStructure(markdown);
  for (const image of structure.images) ignored.fill(1, image.from, image.to);
  const result: WikiLinkOccurrence[] = [];
  for (let from = 0; from < markdown.length - 3; from += 1) {
    if (
      ignored[from] ||
      markdown.slice(from, from + 2) !== "[[" ||
      isMarkdownEscaped(markdown, from) ||
      markdown[from - 1] === "!"
    )
      continue;
    const cell = structure.tableCells.find((candidate) => candidate.from <= from && candidate.to > from);
    const inTable = options?.inTable ?? Boolean(cell);
    const rawBody = markdown.slice(from + 2, cell?.to ?? markdown.length);
    const decoded = inTable ? decodeTableWikiBody(rawBody) : null;
    const text = decoded?.text ?? rawBody;
    const rawOffset = (index: number) => from + 2 + (decoded?.offsets[index] ?? index);
    let end = 0;
    for (; end < text.length - 1; end += 1) {
      if (ignored[rawOffset(end)] || text[end] === "\n" || text[end] === "\r") break;
      if (isMarkdownEscaped(text, end)) continue;
      if (text.slice(end, end + 2) === "]]") break;
      if (text[end] === "[") break;
    }
    if (text.slice(end, end + 2) !== "]]" || ignored[rawOffset(end)]) continue;
    const to = rawOffset(end);
    const body = text.slice(0, end);
    let separator = -1;
    for (let index = 0; index < body.length; index += 1) {
      if (body[index] === "|" && !isMarkdownEscaped(body, index)) {
        separator = index;
        break;
      }
    }
    const unescape = (value: string) => value.replace(/\\([\\|\[\]])/g, "$1").trim();
    const target = unescape(body.slice(0, separator < 0 ? undefined : separator));
    if (!target) continue;
    const alias = separator < 0 ? null : unescape(body.slice(separator + 1)) || null;
    const date = dateKeySchema.safeParse(target);
    result.push({
      ordinal: result.length,
      from,
      to: to + 2,
      target,
      alias,
      raw: markdown.slice(from, to + 2),
      date: date.success ? date.data : null,
      targetFrom: from + 2,
      targetTo: separator < 0 ? to : rawOffset(separator),
      ...(inTable ? { inTable: true as const } : {}),
    });
    from = to + 1;
  }
  return result;
}
