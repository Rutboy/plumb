const namedCharacterReferences = new Map<string, string>([
  ["amp", "&"],
  ["AMP", "&"],
  ["lt", "<"],
  ["LT", "<"],
  ["gt", ">"],
  ["GT", ">"],
  ["quot", '"'],
  ["QUOT", '"'],
  ["nbsp", "\u00a0"],
]);

const escapableMarkdownPunctuation = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/;

export interface HtmlCharacterReference {
  value: string;
  to: number;
}

export interface MarkdownSearchProjection {
  text: string;
  /** Maps every source-string boundary to a boundary in `text`. */
  sourceOffsets: Uint32Array;
  /** Marks output characters produced by decoding a character reference. */
  decodedCharacters: Uint8Array;
}

function numericCharacterReference(codePoint: number): string {
  if (codePoint === 0 || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) return "\ufffd";
  return String.fromCodePoint(codePoint);
}

export function findHtmlCharacterReferenceAt(markdown: string, from: number): HtmlCharacterReference | null {
  if (markdown[from] !== "&") return null;
  const semicolon = markdown.indexOf(";", from + 1);
  if (semicolon < 0) return null;
  const body = markdown.slice(from + 1, semicolon);
  let value: string | undefined;

  if (/^#x[\da-f]+$/i.test(body)) value = numericCharacterReference(Number.parseInt(body.slice(2), 16));
  else if (/^#\d+$/.test(body)) value = numericCharacterReference(Number.parseInt(body.slice(1), 10));
  else value = namedCharacterReferences.get(body);

  return value === undefined ? null : { value, to: semicolon + 1 };
}

function literalCodeCharacters(markdown: string): Uint8Array {
  const literal = new Uint8Array(markdown.length);
  const mark = (from: number, to: number) => literal.fill(1, from, to);

  let fence: { marker: "`" | "~"; length: number } | null = null;
  let lineStart = 0;
  while (lineStart <= markdown.length) {
    const newline = markdown.indexOf("\n", lineStart);
    const lineEnd = newline < 0 ? markdown.length : newline + 1;
    const line = markdown.slice(lineStart, newline < 0 ? markdown.length : newline);
    const match = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      mark(lineStart, lineEnd);
      if (match && match[1]![0] === fence.marker && match[1]!.length >= fence.length) fence = null;
    } else if (match) {
      fence = { marker: match[1]![0] as "`" | "~", length: match[1]!.length };
      mark(lineStart, lineEnd);
    }
    if (newline < 0) break;
    lineStart = newline + 1;
  }

  for (let index = 0; index < markdown.length; ) {
    if (literal[index] || markdown[index] !== "`") {
      index += 1;
      continue;
    }
    let runEnd = index + 1;
    while (markdown[runEnd] === "`") runEnd += 1;
    const delimiter = markdown.slice(index, runEnd);
    const close = markdown.indexOf(delimiter, runEnd);
    if (close < 0) {
      index = runEnd;
      continue;
    }
    mark(index, close + delimiter.length);
    index = close + delimiter.length;
  }

  return literal;
}

export function projectMarkdownForSearch(markdown: string): MarkdownSearchProjection {
  const literal = literalCodeCharacters(markdown);
  const sourceOffsets = new Uint32Array(markdown.length + 1);
  const decodedCharacterIndexes: number[] = [];
  let text = "";

  for (let index = 0; index < markdown.length; ) {
    const outputFrom = text.length;
    let to = index + 1;
    let value = markdown[index]!;
    let decodedReference = false;

    if (!literal[index]) {
      const reference = findHtmlCharacterReferenceAt(markdown, index);
      if (reference) {
        value = reference.value;
        to = reference.to;
        decodedReference = true;
      } else if (
        markdown[index] === "\\" &&
        index + 1 < markdown.length &&
        !literal[index + 1] &&
        escapableMarkdownPunctuation.test(markdown[index + 1]!)
      ) {
        value = markdown[index + 1]!;
        to = index + 2;
      }
    }

    sourceOffsets[index] = outputFrom;
    for (let cursor = index + 1; cursor < to; cursor += 1) sourceOffsets[cursor] = outputFrom;
    text += value;
    if (decodedReference) {
      for (let cursor = outputFrom; cursor < text.length; cursor += 1) decodedCharacterIndexes.push(cursor);
    }
    sourceOffsets[to] = text.length;
    index = to;
  }

  const decodedCharacters = new Uint8Array(text.length);
  for (const index of decodedCharacterIndexes) decodedCharacters[index] = 1;
  return { text, sourceOffsets, decodedCharacters };
}
