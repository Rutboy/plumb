import { ignoredMarkdownCharacters, isMarkdownEscaped, markdownCharacterBefore } from "@/lib/markdown-symbols";
import { findWikiLinks } from "@/lib/wiki-links";
import { markdownStructure } from "@/lib/markdown-structure";

const hashtagCharacter = /[\p{L}\p{N}\p{M}_-]/u;
const hashtagQueryPattern = /^#([\p{L}\p{N}\p{M}_-]+(?:\/[\p{L}\p{N}\p{M}_-]+)*)$/u;
const hashtagCatalogQueryPattern = /^#((?:[\p{L}\p{N}\p{M}_-]+(?:\/[\p{L}\p{N}\p{M}_-]+)*\/?)?)$/u;

export interface HashtagOccurrence {
  value: string;
  normalized: string;
  from: number;
  to: number;
}

export function normalizeHashtag(value: string): string {
  return value.normalize("NFC").toLocaleLowerCase("ru-RU");
}

export function hashtagMatchesQuery(normalized: string, query: string, includeDescendants = true): boolean {
  return normalized === query || (includeDescendants && normalized.startsWith(`${query}/`));
}

function hashtagCharacterAt(
  markdown: string,
  index: number,
  ignored: Uint8Array,
): { value: string; width: number } | null {
  if (index >= markdown.length || ignored[index]) return null;
  const character = String.fromCodePoint(markdown.codePointAt(index)!);
  if (hashtagCharacter.test(character)) return { value: character, width: character.length };
  // Markdown serializers escape punctuation that could otherwise start inline
  // formatting. It is still the same visible hashtag character.
  const escaped = markdown[index + 1];
  if (character === "\\" && (escaped === "_" || escaped === "-") && !ignored[index + 1]) {
    return { value: escaped, width: 2 };
  }
  return null;
}

export function findHashtags(markdown: string): HashtagOccurrence[] {
  if (!markdown.includes("#")) return [];
  const ignored = ignoredMarkdownCharacters(markdown);
  for (const image of markdownStructure(markdown).images) ignored.fill(1, image.from, image.to);
  for (const link of findWikiLinks(markdown)) ignored.fill(1, link.from, link.to);
  const occurrences: HashtagOccurrence[] = [];

  for (let index = 0; index < markdown.length; index += 1) {
    if (markdown[index] !== "#" || ignored[index]) continue;
    // Milkdown escapes a hash that should remain visible as ordinary text.
    // Include that Markdown escape in the source range so consumers can replace
    // the serialized occurrence with its readable `#${value}` representation.
    const from = isMarkdownEscaped(markdown, index) ? index - 1 : index;
    const previous = markdownCharacterBefore(markdown, from);
    const first = hashtagCharacterAt(markdown, index + 1, ignored);
    if (!first || previous === "#" || previous === "/" || hashtagCharacter.test(previous)) continue;

    let to = index + 1;
    let value = "";
    let character: ReturnType<typeof hashtagCharacterAt> = first;
    while (character) {
      value += character.value;
      to += character.width;
      character = hashtagCharacterAt(markdown, to, ignored);
      if (!character && markdown[to] === "/" && !ignored[to] && hashtagCharacterAt(markdown, to + 1, ignored)) {
        value += "/";
        to += 1;
        character = hashtagCharacterAt(markdown, to, ignored);
      }
    }
    occurrences.push({ value, normalized: normalizeHashtag(value), from, to });
    index = to - 1;
  }

  return occurrences;
}

export function extractUniqueHashtags(markdown: string): Array<{ normalized: string; display: string }> {
  const unique = new Map<string, string>();
  for (const tag of findHashtags(markdown)) {
    if (!unique.has(tag.normalized)) unique.set(tag.normalized, tag.value);
  }
  return [...unique].map(([normalized, display]) => ({ normalized, display }));
}

export function parseExactHashtagQuery(query: string): string | null {
  const match = hashtagQueryPattern.exec(query.trim());
  return match ? normalizeHashtag(match[1]!) : null;
}

export function parseHashtagCatalogQuery(query: string): string | null {
  const match = hashtagCatalogQueryPattern.exec(query.trim());
  return match ? normalizeHashtag(match[1]!) : null;
}
