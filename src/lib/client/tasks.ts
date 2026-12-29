import { editorText } from "@/i18n";
import { local, uuid } from "@/platform";
import { noteProjections } from "@/autosave";
import { parseDateKey, localDateToDateKey, type DateKey } from "@/lib/date";
import type { TaskItem, TaskAction, TaskView, TaskListResponse } from "@/lib/task-contract";
import type { Note, ChecklistEntry, ChecklistChange, WikiBinding } from "@/model";
import {
  TaskMarkdownAnalysis,
  appendTaskMarkdownBlock,
  parseMarkdownTasks,
  reconcileTaskBindings,
  removeTaskMarkdownBlock,
  setTaskMarkdownStatus,
  type TaskEditorBinding,
} from "@/lib/tasks/markdown";
import { findWikiLinks } from "@/lib/wiki-links";
import { nextRecurrenceDate } from "@/lib/tasks/recurrence";
import { taskSummary } from "@/lib/tasks/summary";

export const TASKS_CHANGED = "tasks-changed";

function entry(id: string): ChecklistEntry {
  return { id, plannedDate: null, recurrence: null, occurrenceDate: null, seriesId: null, nextId: null };
}

export function checklist(note: Note) {
  return note.checklist ?? [];
}
// Scoped to one mounted editor, like the clipboard and Undo receipts. Only
// explicit editor UUIDs can revive entries absent from the committed checklist.
export function reconcileChecklist(
  note: Note,
  markdown: string,
  bindings?: TaskEditorBinding[],
  detached?: ReadonlyMap<string, ChecklistEntry>,
) {
  const previous = checklist(note);
  const byId = new Map(previous.map((v) => [v.id, v]));
  const before = parseMarkdownTasks(note.markdown).flatMap((t, i) =>
    previous[i] ? [{ ...t, id: previous[i].id }] : [],
  );
  const analysis = new TaskMarkdownAnalysis(markdown);
  const valid = bindings?.length === analysis.tasksFor(markdown).length ? bindings : undefined;
  return reconcileTaskBindings(before, markdown, { bindings: valid, createId: uuid, analysis }).tasks.map(
    (t) => byId.get(t.id) ?? (valid?.[t.ordinal]?.id === t.id ? detached?.get(t.id) : undefined) ?? entry(t.id),
  );
}
export function taskItems(note: Note, spaceId: string): TaskItem[] {
  return note.area === "notes" ? sourceTasks(note, spaceId) : [];
}
// The editor can still change Markdown statuses in Archive and Templates.
// Only the active task lists and linked journal block filter by area.
function sourceTasks(note: Note, spaceId: string): TaskItem[] {
  if (note.deletedAt || !note.checklist?.length) return [];
  const metadata = checklist(note);
  return taskSummary(note)
    .slice(0, metadata.length)
    .map((t, ordinal) => {
      const meta = metadata[ordinal];
      const date = note.day ? parseDateKey(note.day) : null;
      const effectiveDate = date ?? meta.plannedDate;
      return {
        id: meta.id,
        spaceId,
        text: t.text,
        status: t.status === "OPEN" && effectiveDate ? "SCHEDULED" : t.status,
        source: {
          kind: date ? "JOURNAL" : "REGULAR",
          noteId: date ? null : note.id,
          date,
          title: note.title,
          area: note.area === "templates" ? "TEMPLATES" : note.area === "archive" ? "ARCHIVE" : "NOTES",
        },
        effectiveDate,
        plannedDate: meta.plannedDate,
        recurrence: meta.recurrence,
        occurrenceDate: meta.occurrenceDate,
        ordinal,
        version: [note.id, note.revision, note.taskEpoch ?? 0, ordinal].join("/"),
      };
    });
}
export async function loadTasks({
  spaceId,
  view,
  date,
  today,
  includeClosed,
  cursor,
  signal,
}: {
  spaceId: string;
  view: TaskView;
  date?: DateKey;
  today: DateKey;
  includeClosed: boolean;
  cursor?: string;
  signal?: AbortSignal;
}): Promise<TaskListResponse> {
  const data = await local.snapshot(spaceId);
  signal?.throwIfAborted();
  const query = new URLSearchParams({ spaceId, view, today });
  if (date) query.set("date", date);
  if (includeClosed) query.set("includeClosed", "1");
  const tasks = data.notes
    .flatMap((n) => {
      if (!n.checklist?.length || (date && (n.day || !n.checklist.some((item) => item.plannedDate === date))))
        return [];
      return taskItems(n, spaceId);
    })
    .filter((t) => matchesTaskQuery(t, query));
  tasks.sort((a, b) =>
    a.effectiveDate === b.effectiveDate
      ? a.id.localeCompare(b.id)
      : a.effectiveDate === null
        ? 1
        : b.effectiveDate === null
          ? -1
          : a.effectiveDate.localeCompare(b.effectiveDate),
  );
  const offset = Number(cursor ?? 0);
  return {
    tasks: tasks.slice(offset, offset + 100),
    canEdit: true,
    nextCursor: tasks.length > offset + 100 ? String(offset + 100) : null,
  };
}
export async function loadTask(id: string, signal?: AbortSignal, source?: { spaceId: string; noteId: string }) {
  for (const space of source ? [{ id: source.spaceId }] : (await local.bootstrap()).workspaces) {
    signal?.throwIfAborted();
    const data = await local.snapshot(space.id);
    const task = data.notes
      .filter((n) => !source || n.id === source.noteId)
      .flatMap((n) => (source ? sourceTasks(n, space.id) : taskItems(n, space.id)))
      .find((t) => t.id === id);
    if (task) return { task, canEdit: true };
  }
  throw Error("missing");
}
function patch(
  note: Note,
  markdown: string,
  entries: ChecklistEntry[],
  bindings: WikiBinding[],
  create = false,
): ChecklistChange {
  if (parseMarkdownTasks(markdown).length !== entries.length) throw Error("conflict");
  return {
    id: note.id,
    day: note.day,
    revision: note.revision,
    epoch: note.taskEpoch ?? 0,
    create,
    markdown,
    checklist: entries,
    wikiBindings: bindings,
    ...noteProjections(markdown),
  };
}
function emptyDay(day: DateKey): Note {
  return {
    day,
    id: uuid(),
    markdown: "",
    title: "",
    updatedAt: "",
    folderId: null,
    area: "notes",
    deletedAt: null,
    revision: 0,
  };
}

export function planTaskChange(notes: Note[], task: TaskItem, action: TaskAction) {
  const source = notes.find(
    (n) => !n.deletedAt && (task.source.kind === "JOURNAL" ? n.day === task.source.date : n.id === task.source.noteId),
  );
  if (!source) throw Error("missing");
  if (source.area !== "notes" && action.action !== "status") throw Error("TASK_SOURCE_INACTIVE");
  const current = sourceTasks(source, task.spaceId)[task.ordinal];
  if (current?.id !== task.id || current.version !== task.version) throw Error("conflict");
  let markdown = source.markdown;
  let bindings = source.wikiBindings ?? [];
  let entries = [...checklist(source)];
  const meta = { ...entries[task.ordinal] };
  entries[task.ordinal] = meta;
  const changes: ChecklistChange[] = [];
  function append(day: DateKey | null, block: string, moved: ChecklistEntry[], wiki: WikiBinding[]) {
    const existing = day ? notes.find((n) => !n.deletedAt && n.day === day) : source;
    const target = existing ?? emptyDay(day!);
    const same = target.id === source!.id;
    const base = same ? markdown : target.markdown;
    const next = appendTaskMarkdownBlock(base, block);
    const offset = findWikiLinks(base).length;
    const refs = [
      ...(same ? bindings : (target.wikiBindings ?? [])),
      ...wiki.map((b) => ({ ...b, ordinal: b.ordinal + offset })),
    ];
    const combined = [...(same ? entries : checklist(target)), ...moved];
    if (same) {
      markdown = next;
      bindings = refs;
      entries = combined;
    } else changes.push(patch(target, next, combined, refs, !existing));
  }
  if (action.action === "schedule") {
    if (!source.day) meta.plannedDate = action.plannedDate;
    else if (source.day !== action.plannedDate) {
      if (!action.plannedDate) throw Error("date");
      const item = parseMarkdownTasks(markdown)[task.ordinal];
      const removed = removeTaskMarkdownBlock(markdown, item);
      const moved = entries.splice(item.ordinal, removed.removedOrdinals.length);
      const links = findWikiLinks(markdown);
      const offset = links.filter((l) => l.from < item.start).length;
      const count = links.filter((l) => l.from >= item.start && l.from < item.end).length;
      const transfer = bindings
        .filter((b) => b.ordinal >= offset && b.ordinal < offset + count)
        .map((b) => ({ ...b, ordinal: b.ordinal - offset }));
      bindings = bindings.flatMap((b) =>
        b.ordinal < offset ? [b] : b.ordinal >= offset + count ? [{ ...b, ordinal: b.ordinal - count }] : [],
      );
      markdown = removed.markdown;
      append(action.plannedDate, removed.block, moved, transfer);
    }
  } else if (action.action === "recurrence") {
    meta.recurrence = action.recurrence;
    meta.seriesId = action.recurrence ? (meta.seriesId ?? uuid()) : null;
    meta.occurrenceDate = action.recurrence
      ? (meta.occurrenceDate ?? task.effectiveDate ?? action.recurrence.startDate)
      : null;
    if (!source.day && action.recurrence) meta.plannedDate ??= action.recurrence.startDate;
  } else {
    const item = parseMarkdownTasks(markdown)[task.ordinal];
    if (item.status !== action.status) markdown = setTaskMarkdownStatus(markdown, item, action.status);
    if (action.status !== "OPEN" && meta.recurrence && !meta.nextId) {
      const after = meta.occurrenceDate ?? task.effectiveDate ?? localDateToDateKey(new Date());
      const date = nextRecurrenceDate(meta.recurrence, after);
      meta.nextId = uuid();
      const block = setTaskMarkdownStatus(item.block, 0, "OPEN");
      const next = parseMarkdownTasks(block).map((_, i) =>
        i
          ? entry(uuid())
          : { ...meta, id: meta.nextId!, nextId: null, occurrenceDate: date, plannedDate: source.day ? null : date },
      );
      const links = findWikiLinks(source.markdown);
      const offset = links.filter((l) => l.from < item.start).length;
      const count = links.filter((l) => l.from >= item.start && l.from < item.end).length;
      append(
        source.day ? date : null,
        block,
        next,
        bindings
          .filter((b) => b.ordinal >= offset && b.ordinal < offset + count)
          .map((b) => ({ ...b, ordinal: b.ordinal - offset })),
      );
    }
  }
  changes.unshift(patch(source, markdown, entries, bindings));
  return changes;
}
export async function mutateTask(
  task: TaskItem,
  action: TaskAction,
  _requestId: string = uuid(),
): Promise<TaskItem | null> {
  const { notes } = await local.snapshot(task.spaceId);
  const changes = planTaskChange(notes, task, action);
  const source = notes.find((n) => n.id === changes[0].id)!;
  if (source.area === "notes") {
    await local.mutate(task.spaceId, { kind: "checklistChange", changes });
  } else {
    // Same revision-checked edit as a direct checkbox toggle. The native
    // planning transaction intentionally accepts only active sources.
    const { id, revision, epoch, markdown, tags, links, wikiBindings, checklist } = changes[0];
    await local.saveNote(
      task.spaceId,
      {
        kind: "saveNote",
        id,
        revision,
        taskEpoch: epoch,
        checklist,
        title: source.title,
        markdown,
        tags,
        links,
        wikiBindings,
      },
      source.title,
    );
  }
  window.dispatchEvent(
    new CustomEvent(TASKS_CHANGED, { detail: { spaceId: task.spaceId, ids: changes.map((c) => c.id) } }),
  );
  const updated = await local.snapshot(task.spaceId);
  return (
    updated.notes
      .filter((n) => changes.some((c) => c.id === n.id))
      .flatMap((n) => sourceTasks(n, task.spaceId))
      .find((t) => t.id === task.id) ?? null
  );
}
export function taskErrorMessage(cause: unknown) {
  if (cause === "conflict" || (cause instanceof Error && cause.message === "conflict"))
    return editorText("Задача изменилась в заметке. Обновите список и попробуйте ещё раз.");
  return editorText("Не удалось изменить задачу. Попробуйте ещё раз.");
}

function matchesTaskQuery(task: TaskItem, query: URLSearchParams) {
  if (task.spaceId !== query.get("spaceId")) return false;
  if (query.has("noteId") && task.source.noteId !== query.get("noteId")) return false;
  if (query.has("journalDate") && task.source.date !== query.get("journalDate")) return false;
  if ((!query.has("includeClosed") || query.has("date")) && (task.status === "DONE" || task.status === "CANCELED"))
    return false;
  if (query.has("date")) return task.source.kind === "REGULAR" && task.effectiveDate === query.get("date");
  const view = query.get("view");
  if (view === "notes") return task.source.kind === "REGULAR";
  if (view === "overdue") return task.effectiveDate !== null && task.effectiveDate < query.get("today")!;
  if (view === "upcoming") return task.effectiveDate !== null && task.effectiveDate >= query.get("today")!;
  return true;
}
