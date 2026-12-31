import { findWikiLinks } from "./wiki-links";

// Keep native source ordinals identical to the editor, including GFM escapes.
export function occurrences(markdown: string) {
  return JSON.stringify(
    findWikiLinks(markdown).map(({ ordinal, raw, target, alias, date }) => ({
      ordinal,
      raw,
      label: alias ?? target,
      date,
    })),
  );
}
