import { ignoredMarkdownCharacters, isMarkdownEscaped, markdownCharacterBefore } from "@/lib/markdown-symbols";
import { findWikiLinks } from "@/lib/wiki-links";
import { markdownStructure } from "@/lib/markdown-structure";
export type { MentionSuggestion } from "@/lib/note-search";

const mentionCharacter = /[\p{L}\p{N}\p{M}_-]/u;
const exactMentionPattern = /^@([\p{L}\p{N}\p{M}_-]+)$/u;
const mentionCatalogPattern = /^@([\p{L}\p{N}\p{M}_-]*)$/u;

export interface MentionOccurrence {
  ordinal: number;
  value: string;
  normalized: string;
  from: number;
  to: number;
}

export interface MemberMentionBinding {
  ordinal: number;
  userId: string;
}

export function normalizeMention(value: string): string {
  return value.normalize("NFC").toLocaleLowerCase("ru-RU");
}

/** Portable single-token label; identity is always kept outside Markdown. */
export function memberMentionLabel(name: string): string {
  return (
    name
      .normalize("NFC")
      .trim()
      .replace(/\s+/g, "_")
      .replace(/[^\p{L}\p{N}\p{M}_-]/gu, "") || "участник"
  );
}

export function findMentions(markdown: string): MentionOccurrence[] {
  if (!markdown.includes("@")) return [];
  const ignored = ignoredMarkdownCharacters(markdown);
  for (const image of markdownStructure(markdown).images) ignored.fill(1, image.from, image.to);
  for (const link of findWikiLinks(markdown)) ignored.fill(1, link.from, link.to);
  const result: MentionOccurrence[] = [];
  for (let from = 0; from < markdown.length; from += 1) {
    if (markdown[from] !== "@" || ignored[from] || isMarkdownEscaped(markdown, from)) continue;
    const previous = markdownCharacterBefore(markdown, from);
    if (previous && (mentionCharacter.test(previous) || /[@./\\:+]/.test(previous))) continue;
    let to = from + 1;
    let value = "";
    while (to < markdown.length && !ignored[to]) {
      const codePoint = String.fromCodePoint(markdown.codePointAt(to)!);
      if (mentionCharacter.test(codePoint)) {
        value += codePoint;
        to += codePoint.length;
        continue;
      }
      if (markdown[to] === "\\" && /[_-]/.test(markdown[to + 1] ?? "")) {
        value += markdown[to + 1];
        to += 2;
        continue;
      }
      break;
    }
    if (!value || markdown[to] === "/" || (markdown[to] === "." && /^\.[\p{L}\p{N}]/u.test(markdown.slice(to))))
      continue;
    result.push({ ordinal: result.length, from, to, value, normalized: normalizeMention(value) });
    from = to - 1;
  }
  return result;
}

export function extractUniqueMentions(markdown: string): Array<{ normalized: string; display: string }> {
  const unique = new Map<string, string>();
  for (const occurrence of findMentions(markdown))
    if (!unique.has(occurrence.normalized)) unique.set(occurrence.normalized, occurrence.value);
  return [...unique].map(([normalized, display]) => ({ normalized, display }));
}

export function parseExactMentionQuery(query: string): string | null {
  const match = exactMentionPattern.exec(query.trim());
  return match ? normalizeMention(match[1]!) : null;
}

export function parseMentionCatalogQuery(query: string): string | null {
  const match = mentionCatalogPattern.exec(query.trim());
  return match ? normalizeMention(match[1]!) : null;
}
