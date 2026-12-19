import type { EditorConnectionKind } from "./types";

export type ConnectionQuery = { kind: EditorConnectionKind; query: string; from: number; to: number };

/** Offsets refer to visible text before an empty caret in one text block. */
export function findConnectionQuery(text: string): ConnectionQuery | null {
  const wiki = /\[\[([^\[\]\n\r|]*)$/u.exec(text);
  if (wiki) {
    let slashes = 0;
    for (let index = wiki.index - 1; index >= 0 && text[index] === "\\"; index -= 1) slashes += 1;
    if (slashes % 2 === 0 && text[wiki.index - 1] !== "!") {
      return { kind: "wiki", query: wiki[1]!, from: wiki.index, to: text.length };
    }
  }
  const symbol = /(?:^|[\s(])([#@])([\p{L}\p{N}\p{M}_/-]*)$/u.exec(text);
  if (!symbol) return null;
  return {
    kind: symbol[1] === "#" ? "tag" : "mention",
    query: symbol[2]!,
    from: text.length - symbol[2]!.length - 1,
    to: text.length,
  };
}
