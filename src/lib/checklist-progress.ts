export type ChecklistProgress = {
  total: number;
  completed: number;
  remaining: number;
  ratio: number;
};

const listItem = /^((?:[-+*]|\d+[.)]))([\t ]+)(.*)$/;
const taskMarker = /^\[([ xX])\](?=[\t ]|$)/;
const fenceStart = /^(`{3,}|~{3,})/;

function indentation(value: string): { content: string; width: number } {
  let index = 0;
  let width = 0;
  while (index < value.length) {
    if (value[index] === " ") width += 1;
    else if (value[index] === "\t") width += 4 - (width % 4);
    else break;
    index += 1;
  }
  return { content: value.slice(index), width };
}

function stripBlockQuote(value: string): { content: string; depth: number } {
  let content = value;
  let depth = 0;
  while (true) {
    const marker = content.match(/^[\t ]{0,3}>[\t ]?/);
    if (!marker) return { content, depth };
    content = content.slice(marker[0].length);
    depth += 1;
  }
}

/**
 * Derive a day's checklist progress from its canonical Markdown.
 *
 * This deliberately implements only the small GFM surface needed here. It
 * tracks fenced code blocks before recognizing task-list markers, so examples
 * in code are never treated as real tasks and the Markdown is never changed.
 */
export function getChecklistProgress(markdown: string): ChecklistProgress | null {
  let fence: { marker: "`" | "~"; length: number; containerIndent: number; quoteDepth: number } | null = null;
  let listContentIndents: number[] = [];
  let quoteDepth = 0;
  let total = 0;
  let completed = 0;

  for (const line of markdown.split(/\r?\n/)) {
    const quoted = stripBlockQuote(line);
    if (quoted.depth !== quoteDepth) {
      listContentIndents = [];
      quoteDepth = quoted.depth;
    }
    const indented = indentation(quoted.content);
    if (fence) {
      const leftContainer =
        quoted.depth < fence.quoteDepth ||
        (quoted.depth === fence.quoteDepth && indented.content.length > 0 && indented.width < fence.containerIndent);
      if (leftContainer) fence = null;
      else {
        const relativeIndent = indented.width - fence.containerIndent;
        const closingFence = new RegExp(`^${fence.marker === "`" ? "`" : "~"}{${fence.length},}[\\t ]*$`);
        if (
          quoted.depth === fence.quoteDepth &&
          relativeIndent >= 0 &&
          relativeIndent <= 3 &&
          closingFence.test(indented.content)
        )
          fence = null;
        continue;
      }
    }

    if (indented.content.length === 0) continue;
    const containerIndent = [...listContentIndents].reverse().find((value) => value <= indented.width) ?? 0;
    const relativeIndent = indented.width - containerIndent;
    const openingFence = relativeIndent <= 3 ? indented.content.match(fenceStart) : null;
    if (openingFence) {
      fence = {
        marker: openingFence[1][0] as "`" | "~",
        length: openingFence[1].length,
        containerIndent,
        quoteDepth,
      };
      continue;
    }

    const item = relativeIndent <= 3 ? indented.content.match(listItem) : null;
    if (!item) {
      if (indented.width === 0) listContentIndents = [];
      continue;
    }

    const task = item[3].match(taskMarker);
    if (task) {
      total += 1;
      if (task[1].toLowerCase() === "x") completed += 1;
    }

    listContentIndents = listContentIndents.filter((value) => value <= indented.width);
    listContentIndents.push(indented.width + item[1].length + indentation(item[2]).width);
  }

  if (total === 0) return null;
  return {
    total,
    completed,
    remaining: total - completed,
    ratio: completed / total,
  };
}
