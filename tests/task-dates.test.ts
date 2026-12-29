import { expect, it, vi, afterEach } from "vitest";
import { checklist, taskItems, planTaskChange, loadTask, loadTasks, reconcileChecklist } from "@/lib/client/tasks";
import { parseDateKey } from "@/lib/date";
import type { Note, ChecklistChange } from "@/model";
import type { TaskAction } from "@/lib/task-contract";
import { local } from "@/platform";

const ws = crypto.randomUUID();
const date = parseDateKey;
const note = (markdown: string, day: string | null = null): Note => {
  const n: Note = {
    id: crypto.randomUUID(),
    title: "Plan",
    area: "notes",
    folderId: null,
    day,
    markdown,
    revision: 0,
    deletedAt: null,
    updatedAt: "",
  };
  n.checklist = reconcileChecklist({ ...n, markdown: "" }, markdown);
  return n;
};
function apply(n: Note, change: ChecklistChange) {
  return {
    ...n,
    ...change,
    revision: n.revision + Number(n.markdown !== change.markdown),
    taskEpoch: change.epoch + 1,
  };
}
afterEach(() => vi.restoreAllMocks());

// KakDela e2e/tasks.spec.ts: archive and template checkboxes stay editable.
it.each(["archive", "templates"] as const)(
  "keeps %s task bindings available only to the source editor",
  async (area) => {
    const markdown = "- [ ] Активная задача\n- [x] Завершённая\n- [-] Отменённая\n";
    const source = note(markdown);
    const today = date("2026-10-19");
    checklist(source)[0].plannedDate = today;
    const before = taskItems(source, ws);
    source.area = area;
    vi.spyOn(local, "snapshot").mockResolvedValue({
      notes: [source],
      folders: [],
      references: [],
      calendars: [],
      events: [],
    });
    for (const view of ["all", "overdue", "upcoming", "notes"] as const) {
      expect((await loadTasks({ spaceId: ws, today, view, includeClosed: true })).tasks).toEqual([]);
    }
    expect((await loadTasks({ spaceId: ws, today, date: today, view: "notes", includeClosed: false })).tasks).toEqual(
      [],
    );
    const { task } = await loadTask(before[0].id, undefined, { spaceId: ws, noteId: source.id });
    expect(task.source.area).toBe(area.toUpperCase());
    expect(() => planTaskChange([source], task, { action: "schedule", plannedDate: null })).toThrow();
    expect(() => planTaskChange([source], task, { action: "recurrence", recurrence: null })).toThrow();
    const [change] = planTaskChange([source], task, { action: "status", status: "CANCELED" });
    expect(change.markdown).toBe(markdown.replace("[ ]", "[-]"));
    source.area = "notes";
    expect(taskItems(source, ws)).toEqual(before);
    expect(source.markdown).toBe(markdown);
  },
);

it.each(["archive", "templates"] as const)("continues an existing series once while in %s", async (area) => {
  const active = note("- [ ] Weekly [[Book]]");
  active.wikiBindings = [{ kind: "WIKI", ordinal: 0, targetId: crypto.randomUUID() }];
  const [planned] = planTaskChange([active], taskItems(active, ws)[0], {
    action: "recurrence",
    recurrence: { version: 1, unit: "WEEK", interval: 1, startDate: date("2026-10-19") },
  });
  let source = apply(active, planned);
  source.area = area;
  const id = checklist(source)[0].id;
  vi.spyOn(local, "snapshot").mockImplementation(async () => ({
    notes: [source],
    folders: [],
    references: [],
    calendars: [],
    events: [],
  }));
  for (const status of ["CANCELED", "OPEN", "DONE"] as const) {
    const { task } = await loadTask(id, undefined, { noteId: source.id, spaceId: ws });
    const [change] = planTaskChange([source], task, { action: "status", status });
    source = apply(source, change);
    expect(taskItems(source, ws)).toEqual([]);
  }
  source.area = "notes";
  const tasks = taskItems(source, ws);
  expect(tasks).toHaveLength(2);
  expect(tasks[0]).toMatchObject({ id, status: "DONE" });
  expect(tasks[1]).toMatchObject({ id: checklist(source)[0].nextId, status: "SCHEDULED", plannedDate: "2026-10-26" });
  expect(source.wikiBindings).toEqual([active.wikiBindings[0], { ...active.wikiBindings[0], ordinal: 1 }]);
});

it("keeps the authored monthly recurrence anchor across short months and generates successors once", () => {
  let source = note("- [ ] Test");
  const update = (action: TaskAction, index = 0) => {
    const edits = planTaskChange([source], taskItems(source, ws)[index], action);
    expect(edits).toHaveLength(1);
    source = apply(source, edits[0]);
  };
  update({
    action: "recurrence",
    recurrence: { version: 1, unit: "MONTH", interval: 1, startDate: date("2026-01-31") },
  });
  update({ action: "status", status: "DONE" });
  expect(taskItems(source, ws)[1].plannedDate).toBe("2026-02-28");
  update({ action: "status", status: "OPEN" });
  update({ action: "status", status: "DONE" });
  expect(taskItems(source, ws)).toHaveLength(2);
  update({ action: "status", status: "CANCELED" }, 1);
  const items = taskItems(source, ws);
  expect(items).toHaveLength(3);
  expect(items[2].effectiveDate).toBe("2026-03-31");
  expect(items[2].recurrence?.startDate).toBe("2026-01-31");
  expect(source.markdown).toContain("- [-] Test");
  expect(new Set(items.map((t) => t.id)).size).toBe(3);
});
it("moves the subtree, metadata and link bindings without rewriting neighboring Markdown", () => {
  const source = note("Before\r\n\r\n- [ ] Parent\r\n  - [ ] Child [[Book]]\r\n- [ ] Stay\r\n", "2026-01-01");
  source.wikiBindings = [{ kind: "WIKI", ordinal: 0, targetId: crypto.randomUUID() }];
  const target = note("[[Other]]", "2026-01-02");
  const ids = checklist(source).map((t) => t.id);
  const [left, right] = planTaskChange([source, target], taskItems(source, ws)[0], {
    action: "schedule",
    plannedDate: date("2026-01-02"),
  });
  expect(left.markdown).toBe("Before\r\n\r\n- [ ] Stay\r\n");
  expect(right.markdown).toContain("- [ ] Parent\n  - [ ] Child [[Book]]");
  expect(left.checklist.map((t) => t.id)).toEqual(ids.slice(2));
  expect(checklist(source).map((t) => t.id)).toEqual(ids);
  expect(right.checklist.map((t) => t.id)).toEqual(ids.slice(0, 2));
  expect(left.wikiBindings).toEqual([]);
  expect(right.wikiBindings).toEqual([{ ...source.wikiBindings[0], ordinal: 1 }]);
});
it("uses the editor identity for duplicate checkboxes after reordering", () => {
  const n = note("- [ ] Same\n- [ ] Same");
  const ids = checklist(n)
    .reverse()
    .map((t) => t.id);
  expect(
    reconcileChecklist(
      n,
      n.markdown,
      ids.map((id, ordinal) => ({ id, ordinal })),
    ).map((t) => t.id),
  ).toEqual(ids);
});
it("lists by civil date, excluding archive, templates, trash and finished tasks", async () => {
  const notes = [
    note("- [ ] Past\n- [x] Closed", "2026-02-28"),
    note("- [ ] Today", "2026-03-01"),
    note("- [ ] Later", "2026-03-02"),
    note("- [ ] No date"),
    { ...note("- [ ] Hidden"), area: "archive" as const },
    { ...note("- [ ] Copy"), area: "templates" as const },
    { ...note("- [ ] Trash"), deletedAt: "now" },
  ];
  vi.spyOn(local, "snapshot").mockResolvedValue({ notes, folders: [], references: [], calendars: [], events: [] });
  const query = async (view: "overdue" | "upcoming" | "notes" | "all", includeClosed = false) =>
    (await loadTasks({ view, includeClosed, spaceId: ws, today: date("2026-03-01") })).tasks.map((t) => t.text);
  expect(await query("overdue")).toEqual(["Past"]);
  expect(await query("upcoming")).toEqual(["Today", "Later"]);
  expect(await query("notes")).toEqual(["No date"]);
  expect(await query("all", true)).toHaveLength(5);
});

it("revives a nested cut by UUID after autosave and retry without sharing its series with copies", () => {
  const n = note("- [ ] Milk\n  - [x] Child\n- [ ] Milk");
  const [first, child, second] = checklist(n);
  Object.assign(first, {
    plannedDate: "2027-01-21",
    seriesId: crypto.randomUUID(),
    occurrenceDate: "2027-01-21",
    nextId: crypto.randomUUID(),
    recurrence: { version: 1, unit: "DAY", interval: 2, startDate: "2027-01-21" },
  });
  child.plannedDate = date("2027-02-20");
  const after = { ...n, markdown: "- [ ] Milk", checklist: [second] };
  const detached = new Map([first, child].map((item) => [item.id, item]));
  const body = "- [ ] Milk\n- [ ] Milk\n  - [x] Child";
  const ids = [second.id, first.id, child.id];
  const bindings = ids.map((id, ordinal) => ({ id, ordinal }));
  for (const base of [n, after, after])
    expect(reconcileChecklist(base, body, bindings, detached)).toEqual([second, first, child]);
  const copy = crypto.randomUUID();
  expect(
    reconcileChecklist(after, body + "\n- [ ] Milk", [...bindings, { id: copy, ordinal: 3 }], detached)[3],
  ).toMatchObject({ id: copy, plannedDate: null, seriesId: null, recurrence: null, nextId: null });
  expect(reconcileChecklist(after, body, bindings)[1].plannedDate).toBeNull();
});
