import { findHtmlCharacterReferenceAt } from "@/lib/markdown-search-text";

export function isMarkdownEscaped(value: string, index: number): boolean {
  let backslashes = 0;
  for (let cursor = index - 1; cursor >= 0 && value[cursor] === "\\"; cursor -= 1) backslashes += 1;
  return backslashes % 2 === 1;
}

export function markdownCharacterBefore(value: string, index: number): string {
  if (index <= 0) return "";
  const last = value.charCodeAt(index - 1);
  const width = last >= 0xdc00 && last <= 0xdfff && index > 1 ? 2 : 1;
  return value.slice(index - width, index);
}

/** Source offsets occupied by Markdown syntax that cannot contain prose symbols. */
export function ignoredMarkdownCharacters(markdown: string): Uint8Array {
  const ignored = new Uint8Array(markdown.length);
  const mark = (from: number, to: number) => ignored.fill(1, from, to);
  let fence: { marker: string; length: number } | null = null;
  let indentedCode = false;
  let previousLineBlank = true;
  const listIndents: Array<{ marker: number; content: number }> = [];
  let lineStart = 0;
  while (lineStart <= markdown.length) {
    const newline = markdown.indexOf("\n", lineStart);
    const lineEnd = newline < 0 ? markdown.length : newline + 1;
    const line = markdown.slice(lineStart, newline < 0 ? markdown.length : newline);
    // List and quote containers can wrap fenced code as well.
    const unquoted = line.replace(/^(?: {0,3}> ?)+/, "");
    const indentation = /^ */.exec(unquoted)![0].length;
    const list = /^( *)(?:[-+*]|\d+[.)])( +)/.exec(unquoted);
    const listContainer = list && (indentation <= 3 || listIndents.length > 0);
    if (!fence && listContainer) {
      while (listIndents.length && indentation <= listIndents.at(-1)!.marker) listIndents.pop();
      listIndents.push({ marker: indentation, content: list[0].length });
    } else if (!fence && unquoted.trim()) {
      while (listIndents.length && indentation < listIndents.at(-1)!.content) listIndents.pop();
    }
    const listIndent = listIndents.at(-1)?.content ?? 0;
    const containerLine = listContainer
      ? unquoted.slice(list[0].length)
      : listIndent && indentation >= listIndent
        ? unquoted.slice(listIndent)
        : unquoted;
    const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(containerLine);
    if (fence) {
      mark(lineStart, lineEnd);
      if (match && match[1]![0] === fence.marker && match[1]!.length >= fence.length && !match[2]!.trim()) fence = null;
    } else if (match) {
      fence = { marker: match[1]![0]!, length: match[1]!.length };
      mark(lineStart, lineEnd);
    } else if ((indentation >= listIndent + 4 || /^\t/.test(unquoted)) && (indentedCode || previousLineBlank)) {
      mark(lineStart, lineEnd);
      indentedCode = true;
    } else if (/^ {0,3}\[[^\]]+\]:\s*\S/.test(line)) {
      mark(lineStart, lineEnd);
    }
    if (unquoted.trim() && indentation < listIndent + 4 && !/^\t/.test(unquoted)) indentedCode = false;
    previousLineBlank = !unquoted.trim();
    if (newline < 0) break;
    lineStart = newline + 1;
  }
  for (let index = 0; index < markdown.length; ) {
    if (ignored[index] || markdown[index] !== "`" || isMarkdownEscaped(markdown, index)) {
      index += 1;
      continue;
    }
    let runEnd = index + 1;
    while (markdown[runEnd] === "`") runEnd += 1;
    const length = runEnd - index;
    let close = runEnd;
    let found = false;
    while (close < markdown.length) {
      close = markdown.indexOf("`", close);
      if (close < 0) break;
      let closeEnd = close + 1;
      while (markdown[closeEnd] === "`") closeEnd += 1;
      if (closeEnd - close === length && !ignored[close]) {
        mark(index, closeEnd);
        index = closeEnd;
        found = true;
        break;
      }
      close = closeEnd;
    }
    if (!found) index = runEnd;
  }
  for (let index = 0; index < markdown.length - 1; index += 1) {
    if (ignored[index] || markdown[index] !== "]" || markdown[index + 1] !== "(" || isMarkdownEscaped(markdown, index))
      continue;
    let depth = 1;
    let cursor = index + 2;
    for (; cursor < markdown.length && depth > 0; cursor += 1) {
      if (markdown[cursor] === "\\") {
        cursor += 1;
        continue;
      }
      if (markdown[cursor] === "(") depth += 1;
      else if (markdown[cursor] === ")") depth -= 1;
    }
    mark(index + 1, cursor);
    index = cursor - 1;
  }
  for (const match of markdown.matchAll(
    /(?:<!--[^]*?(?:-->|$)|<\/?[A-Za-z][^>]*>|<[^>\s]+@[^>\s]+>|\b(?:https?:\/\/|mailto:|www\.)[^\s<]+|<https?:\/\/[^>\s]+>)/giu,
  )) {
    mark(match.index, match.index + match[0].length);
  }
  for (let index = 0; index < markdown.length; ) {
    if (ignored[index]) {
      index += 1;
      continue;
    }
    const reference = findHtmlCharacterReferenceAt(markdown, index);
    if (!reference) {
      index += 1;
      continue;
    }
    mark(index, reference.to);
    index = reference.to;
  }
  return ignored;
}
