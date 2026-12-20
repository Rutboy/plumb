import { expect, it, vi, afterEach } from "vitest";
import { checklist, taskItems, planTaskChange, loadTasks, reconcileChecklist } from "@/lib/client/tasks";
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
