import type { ListItem, Nodes, Root } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

const parser = unified().use(remarkParse).use(remarkGfm);

export type TaskMarkdownStatus = "OPEN" | "DONE" | "CANCELED";

export interface MarkdownTask {
  ordinal: number;
  /** Structural path in the parsed Markdown tree, not an identity. */
  path: number[];
  depth: number;
  text: string;
  /** Portable whole list item, including nested content, at root indentation. */
  block: string;
  /** Source range includes the entire item's lines for safe physical moves. */
  start: number;
  end: number;
  markerStart: number;
  markerEnd: number;
  status: TaskMarkdownStatus;
  parentOrdinal: number | null;
  before: string;
  after: string;
}

export interface TaskBindingSnapshot {
  id: string;
  ordinal: number;
  path?: number[];
  depth?: number;
  text: string;
  block?: string;
  status?: TaskMarkdownStatus;
  before?: string;
  after?: string;
}

export interface TaskEditorBinding {
  /** Empty/null means a new item, including a pasted copy. */
  id: string | null;
  ordinal: number;
}

export type BoundMarkdownTask = MarkdownTask & { id: string };

/** One save's immutable source analysis. Never shared between requests or used
 * after a server operation has changed the canonical Markdown. */
export class TaskMarkdownAnalysis {
  private parsed?: MarkdownTask[];
  constructor(readonly source: string) {}
  tasksFor(source: string): MarkdownTask[] {
    return source === this.source ? (this.parsed ??= parseMarkdownTasks(source)) : parseMarkdownTasks(source);
  }
}

function visibleText(node: Nodes): string {
  if (node.type === "html" && /^<br(?:\s[^>]*)?\s*\/?>$/iu.test(node.value)) return "\n";
  if ("value" in node && typeof node.value === "string") return node.value;
  if (node.type === "image" || node.type === "imageReference") return node.alt ?? "";
  if (node.type === "break") return "\n";
  if ("children" in node) return node.children.map((child) => visibleText(child as Nodes)).join("");
  return "";
}

function lineStart(source: string, offset: number) {
  return source.lastIndexOf("\n", Math.max(0, offset - 1)) + 1;
}

function normalizedContext(value: string): string {
  return value.trim().replace(/\s+/gu, " ").slice(0, 160);
}

function normalizedBlock(source: string, from: number, to: number): string {
  const start = lineStart(source, from);
  const prefix = source.slice(start, from);
  return source
    .slice(start, to)
    .split(/\r?\n/u)
    .map((line) => {
      if (line.startsWith(prefix)) return line.slice(prefix.length);
      // Blank list separators may omit the parent indentation/quote prefix.
      if (line.trim() === "") return "";
      if (prefix.includes(">") && /^[\t >]*$/u.test(line)) return "";
      return line;
    })
    .join("\n");
}

/**
 * Parse structure first, then inspect the authored marker. This excludes fenced
 * code, escaped brackets and inline examples and accepts the portable [-]
 * extension without rewriting the source or requiring editor implementation.
 */
export function parseMarkdownTasks(source: string): MarkdownTask[] {
  // Every accepted marker below includes this exact authored sequence.
  if (!/\[[\t xX-]\]/u.test(source)) return [];
  const tree = parser.parse(source) as Root;
  const tasks: MarkdownTask[] = [];

  function visit(node: Nodes, path: number[], listDepth: number, parentOrdinal: number | null) {
    let nextParent = parentOrdinal;
    if (node.type === "listItem") {
      const item = node as ListItem;
      const from = item.position?.start.offset;
      const to = item.position?.end.offset;
      if (from !== undefined && to !== undefined && item.children[0]?.type === "paragraph") {
        const marker = /^(?:[-+*]|\d{1,9}[.)])[\t ]+\[([\t xX-])\](?=[\t \r\n]|$)/u.exec(source.slice(from, to));
        if (marker) {
          const ordinal = tasks.length;
          const firstParagraph = item.children[0];
          const markerOffset = marker[0].lastIndexOf("[");
          const markerStart = from + markerOffset;
          const status: TaskMarkdownStatus = marker[1] === "-" ? "CANCELED" : /x/i.test(marker[1]) ? "DONE" : "OPEN";
          let text = visibleText(firstParagraph).trim();
          // GFM removes recognized [ ]/[x], whereas ordinary Markdown keeps
          // [-] and empty markers as paragraph text.
          if (item.checked === null || item.checked === undefined)
            text = text.replace(/^\[[\t xX-]\](?:[\t ]+|$)/u, "");
          const start = lineStart(source, from);
          let end = to;
          if (source.slice(end, end + 2) === "\r\n") end += 2;
          else if (source[end] === "\n") end += 1;
          tasks.push({
            ordinal,
            path,
            depth: listDepth,
            text,
            block: normalizedBlock(source, from, to),
            start,
            end,
            markerStart,
            markerEnd: markerStart + 3,
            status,
            parentOrdinal,
            before: "",
            after: "",
          });
          nextParent = ordinal;
        }
      }
    }
    if ("children" in node)
      node.children.forEach((child, index) => {
        visit(child as Nodes, [...path, index], listDepth + (node.type === "list" ? 1 : 0), nextParent);
      });
  }

  visit(tree, [], -1, null);
  // Context describes nearby authored structure instead of task text alone.
  // Exclude nested task overlap when finding adjacent task boundaries.
  for (const task of tasks) {
    // Preorder task starts are monotonic. A preceding overlapping item is an
    // ancestor, so ordinary flat lists need only one backward comparison.
    let previousOrdinal = task.ordinal - 1;
    while (previousOrdinal >= 0 && tasks[previousOrdinal].end > task.start) previousOrdinal -= 1;
    const previous = previousOrdinal >= 0 ? tasks[previousOrdinal] : undefined;
    let lower = task.ordinal + 1;
    let upper = tasks.length;
    while (lower < upper) {
      const middle = Math.floor((lower + upper) / 2);
      if (tasks[middle].start < task.end) lower = middle + 1;
      else upper = middle;
    }
    const next = tasks[lower];
    task.before = normalizedContext(source.slice(Math.max(previous?.end ?? 0, task.start - 240), task.start));
    task.after = normalizedContext(source.slice(task.end, Math.min(next?.start ?? source.length, task.end + 240)));
  }
  return tasks;
}

function resolveTask(
  source: string,
  task: number | Pick<MarkdownTask, "ordinal" | "markerStart" | "markerEnd">,
): MarkdownTask {
  const current = parseMarkdownTasks(source)[typeof task === "number" ? task : task.ordinal];
  if (
    !current ||
    (typeof task !== "number" && (task.markerStart !== current.markerStart || task.markerEnd !== current.markerEnd))
  ) {
    throw new Error("Task Markdown binding is stale");
  }
  return current;
}

/** Status mutations touch only the authored checkbox marker. */
export function setTaskMarkdownStatus(
  source: string,
  task: number | Pick<MarkdownTask, "ordinal" | "markerStart" | "markerEnd">,
  status: TaskMarkdownStatus,
): string {
  const item = resolveTask(source, task);
  const marker = status === "DONE" ? "[x]" : status === "CANCELED" ? "[-]" : "[ ]";
  return source.slice(0, item.markerStart) + marker + source.slice(item.markerEnd);
}

export function removeTaskMarkdownBlock(
  source: string,
  task: number | Pick<MarkdownTask, "ordinal" | "markerStart" | "markerEnd">,
): { markdown: string; block: string; removedOrdinals: number[] } {
  const item = resolveTask(source, task);
  const removedOrdinals = parseMarkdownTasks(source)
    .filter((candidate) => candidate.start >= item.start && candidate.end <= item.end)
    .map((candidate) => candidate.ordinal);
  return {
    markdown: source.slice(0, item.start) + source.slice(item.end),
    block: item.block,
    removedOrdinals,
  };
}

export function appendTaskMarkdownBlock(source: string, block: string): string {
  if (!parseMarkdownTasks(block).length) throw new Error("A task block is required");
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  const portable = block.replace(/\r?\n/gu, newline).replace(/[\r\n]+$/u, "");
  // Separate from a trailing paragraph, code block or a list of a different
  // kind. This also avoids accidentally nesting under the destination's last
  // list item and preserves all destination bytes.
  const separator =
    source.length === 0
      ? ""
      : source.endsWith(newline + newline)
        ? ""
        : source.endsWith(newline)
          ? newline
          : newline + newline;
  return source + separator + portable + newline;
}

function contentKey(task: TaskBindingSnapshot | MarkdownTask): string {
  if (task.block) return task.block.replace(/^(?:[-+*]|\d+[.)])[\t ]+\[[\t xX-]\]/u, "- [ ]").trim();
  return task.text;
}

/**
 * Reconcile a derived mapping after a canonical Markdown write. Transient
 * editor ids provide exact identity even for identical items and simultaneous
 * edits/reorders. Source-position/context matching handles imports, older
 * clients and externally authored revisions. No id is serialized to Markdown.
 */
export function reconcileTaskBindings(
  previous: readonly TaskBindingSnapshot[],
  source: string,
  options: { bindings?: readonly TaskEditorBinding[]; createId?: () => string; analysis?: TaskMarkdownAnalysis } = {},
): { tasks: BoundMarkdownTask[]; removedIds: string[] } {
  const parsed = options.analysis?.tasksFor(source) ?? parseMarkdownTasks(source);
  const byId = new Map(previous.map((task) => [task.id, task]));
  const assigned = new Map<number, string>();
  const used = new Set<string>();
  const forceNew = new Set<number>();

  for (const binding of options.bindings ?? []) {
    if (
      !Number.isInteger(binding.ordinal) ||
      !parsed[binding.ordinal] ||
      assigned.has(binding.ordinal) ||
      forceNew.has(binding.ordinal)
    ) {
      throw new Error("Task binding ordinal is invalid or repeated");
    }
    if (!binding.id) {
      forceNew.add(binding.ordinal);
      continue;
    }
    // Server boundaries validate UUIDs and reject ids owned by another note.
    // New editor-generated UUIDs are retained for offline/autosave identity.
    if (used.has(binding.id)) throw new Error("Task binding identity is repeated");
    assigned.set(binding.ordinal, binding.id);
    used.add(binding.id);
  }

  const available = () => previous.filter((task) => !used.has(task.id));
  const pending = () => parsed.filter((task) => !assigned.has(task.ordinal) && !forceNew.has(task.ordinal));
  const bind = (current: MarkdownTask, old: TaskBindingSnapshot) => {
    assigned.set(current.ordinal, old.id);
    used.add(old.id);
  };
  const distance = (current: MarkdownTask, old: TaskBindingSnapshot) => {
    let score = Math.abs(current.ordinal - old.ordinal);
    if (current.depth !== (old.depth ?? current.depth)) score += 4;
    if (old.before && current.before === old.before) score -= 10;
    if (old.after && current.after === old.after) score -= 10;
    if (old.path?.join("/") === current.path.join("/")) score -= 1;
    return score;
  };

  // Build content buckets once: an unchanged large note or a unique-block
  // reorder must not rescan/re-normalize every old task for every new task.
  const previousByContent = new Map<string, TaskBindingSnapshot[]>();
  for (const old of available()) {
    const key = contentKey(old);
    const bucket = previousByContent.get(key) ?? [];
    bucket.push(old);
    previousByContent.set(key, bucket);
  }
  const pendingByContent = new Map<string, number>();
  for (const current of pending()) {
    const key = contentKey(current);
    pendingByContent.set(key, (pendingByContent.get(key) ?? 0) + 1);
  }
  // Exact block anchors preserve reorder independently from offsets/status.
  for (const current of pending()) {
    const key = contentKey(current);
    const matches = previousByContent.get(key)?.filter((old) => !used.has(old.id)) ?? [];
    if (matches.length === 1 && pendingByContent.get(key) === 1) bind(current, matches[0]);
  }
  // Identical siblings remain distinct; contextual/ordinal matching is stable
  // across ordinary reloads and single edits. Exact editor bindings disambiguate
  // operations where identical raw Markdown cannot encode user intent.
  for (const current of pending()) {
    const matches = (previousByContent.get(contentKey(current)) ?? [])
      .filter((old) => !used.has(old.id))
      .sort((left, right) => distance(current, left) - distance(current, right));
    if (matches[0]) bind(current, matches[0]);
  }
  // A checkbox's text can change entirely. Match residual structural slots
  // after unchanged anchors, rather than deriving identity from its text.
  for (const current of pending()) {
    const matches = available()
      .filter((old) => (old.depth ?? current.depth) === current.depth)
      .sort((left, right) => distance(current, left) - distance(current, right));
    if (matches[0]) bind(current, matches[0]);
  }

  const createId = options.createId ?? (() => crypto.randomUUID());
  const allIds = new Set([...byId.keys(), ...assigned.values()]);
  const tasks = parsed.map((task) => {
    let id = assigned.get(task.ordinal);
    if (!id) {
      id = createId();
      if (allIds.has(id)) throw new Error("Task identity generator returned a duplicate");
      allIds.add(id);
    }
    return { ...task, id };
  });
  return { tasks, removedIds: previous.filter((task) => !used.has(task.id)).map((task) => task.id) };
}
