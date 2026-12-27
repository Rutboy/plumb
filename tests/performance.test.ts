import { it, vi, expect, beforeEach } from "vitest";
import { local } from "../src/platform";
import { loadTasks } from "../src/lib/client/tasks";
import { loadNoteSearch } from "../src/lib/client/note-search";
import { summary } from "../src/lib/client/regular-notes";
import { localWikiTargets } from "../src/lib/editor/wiki-note-targets";
import { parseDateKey } from "../src/lib/date";
import { parseCalendarDocument, expandCalendarItem } from "../src/calendar-data";
import type { Snapshot } from "../src/model";
import { taskSummary } from "../src/lib/tasks/summary";
const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));

const ws = "10000000-0000-4000-8000-000000000001";
const today = parseDateKey("2026-12-21");
beforeEach(() => invoke.mockReset());

it("shares overlapping reads but checks the native token on every subsequent read", async () => {
  const first = { ...fixture(2), snapshotToken: "a" };
  invoke.mockResolvedValueOnce(first).mockResolvedValueOnce(null);
  const pending = local.snapshot("shared");
  expect(local.snapshot("shared")).toBe(pending);
  expect(await pending).toBe(first);
  expect(await local.snapshot("shared")).toBe(first);
  expect(invoke.mock.calls).toEqual([
    ["snapshot", { workspace: "shared", known: "" }],
    ["snapshot", { workspace: "shared", known: "a" }],
  ]);
  const next = { ...fixture(2), snapshotToken: "b" };
  next.notes[0].taskEpoch = 2;
  next.notes[0].checklist![0].plannedDate = null;
  invoke.mockResolvedValueOnce(next);
  expect((await loadTasks({ spaceId: "shared", today, view: "all", includeClosed: false })).tasks[0]).toMatchObject({
    plannedDate: null,
    version: "0/1/2/0",
  });
  expect(taskSummary(next.notes[0])).toBe(taskSummary(first.notes[0]));
  const changed = { ...next.notes[0], markdown: "- [x] New" };
  expect(taskSummary(changed, next.notes[0])).toEqual([{ text: "New", status: "DONE" }]);
});

it("does not share an outstanding read across a mutation or a replacement", async () => {
  let resolve!: (state: Snapshot) => void;
  const old = new Promise<Snapshot>((done) => {
    resolve = done;
  });
  const updated = { ...fixture(1), snapshotToken: "current" };
  invoke.mockReturnValueOnce(old).mockResolvedValueOnce(null).mockResolvedValueOnce(updated);
  const pending = local.snapshot("replace");
  await local.mutate("replace", { kind: "trashNote", id: "x" });
  expect(await local.snapshot("replace")).toBe(updated);
  invoke.mockResolvedValueOnce(true);
  await local.restore();
  resolve(fixture(3));
  await expect(pending).rejects.toThrow("conflict");
  invoke.mockResolvedValueOnce(fixture(2));
  expect((await local.snapshot("replace")).notes).toHaveLength(2);
  expect(invoke).toHaveBeenLastCalledWith("snapshot", { workspace: "replace", known: "" });
});

it("revalidates a late read when a write finished before its reply", async () => {
  let resolve!: (state: Snapshot) => void;
  const old = new Promise<Snapshot>((done) => {
    resolve = done;
  });
  const latest = { ...fixture(2), snapshotToken: "latest" };
  invoke.mockReturnValueOnce(old).mockResolvedValueOnce(null).mockResolvedValueOnce(latest);
  const pending = local.snapshot("race");
  await local.mutate("race", { kind: "trashNote", id: "x" });
  resolve(fixture(1));
  expect(await pending).toBe(latest);
});

it("blocks stale repairs from entering a replacement library while restore is pending", async () => {
  const stale = fixture(1);
  stale.notes[0].checklist = [];
  let finish!: (ok: boolean) => void;
  const backup = new Promise<boolean>((done) => {
    finish = done;
  });
  invoke.mockResolvedValueOnce(stale).mockReturnValueOnce(backup).mockResolvedValueOnce(fixture(2));
  const before = local.snapshot("restore");
  const restoring = local.restore();
  const during = local.snapshot("restore");
  await expect(before).rejects.toThrow("conflict");
  expect(invoke).toHaveBeenCalledTimes(2);
  finish(true);
  await restoring;
  expect((await during).notes).toHaveLength(2);
  expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual(["snapshot", "restore_backup", "snapshot"]);
});

it("evicts older snapshots and does not retain cross-space search results", async () => {
  for (const workspace of ["a", "b", "c", "d", "a"]) {
    invoke.mockResolvedValueOnce({ ...fixture(1), snapshotToken: workspace });
    await local.snapshot(workspace, workspace !== "d");
    expect(invoke).toHaveBeenLastCalledWith("snapshot", { workspace, known: "" });
  }
  invoke.mockResolvedValueOnce(null);
  await local.snapshot("c");
  expect(invoke).toHaveBeenLastCalledWith("snapshot", { workspace: "c", known: "c" });
});

it("revalidates the checklist read-back if another write wins the race", async () => {
  const source = fixture(1);
  source.notes[0].checklist = [];
  let resolve!: (state: Snapshot) => void;
  const old = new Promise<Snapshot>((done) => {
    resolve = done;
  });
  const latest = { ...fixture(2), snapshotToken: "after-repair" };
  invoke
    .mockResolvedValueOnce(source)
    .mockResolvedValueOnce(null)
    .mockReturnValueOnce(old)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(latest);
  const pending = local.snapshot("repair-race");
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(3));
  await local.mutate("repair-race", { kind: "trashNote", id: "x" });
  resolve(fixture(1));
  expect(await pending).toBe(latest);
});

it("keeps literal and decoded matches, symbol queries and task repairs", async () => {
  const data = fixture(2);
  data.notes[0].checklist = [];
  data.notes[1].markdown = "R&amp;D #team @reader";
  data.references = [{ noteId: "1", kind: "tag", value: "team" }];
  invoke
    .mockResolvedValueOnce(data)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ ...data, snapshotToken: "fixed", notes: [fixture(1).notes[0], data.notes[1]] });
  await local.snapshot("search");
  expect(invoke.mock.calls[1][1].mutation).toEqual({ kind: "indexChecklist", id: "0", revision: 1, count: 1 });
  for (const query of ["Marker0Z", "R&D", "#team", "@reader"]) {
    invoke.mockResolvedValueOnce(null);
    const result = await loadNoteSearch("search", query, new AbortController().signal, "search", undefined, [
      { id: "search", name: "Team" },
    ]);
    expect(result.regularNotes).toHaveLength(1);
    if (query.startsWith("@")) expect(result.mentions[0].mention).toBe("@reader");
  }
});
function fixture(count: number): Snapshot {
  return {
    notes: Array.from({ length: count }, (_, i) => ({
      id: String(i),
      title: "Entry " + i,
      markdown:
        "Marker" +
        i +
        "Z\n\n" +
        "Planning, review, estimates. ".repeat(1 + (i % 18)) +
        (i % 4 ? "" : "\n\n- [ ] Review"),
      revision: 1,
      area: "notes",
      day: null,
      updatedAt: "",
      deletedAt: null,
      folderId: null,
      checklist:
        i % 4
          ? []
          : [
              {
                id: "task" + i,
                plannedDate: today,
                recurrence: null,
                occurrenceDate: null,
                seriesId: null,
                nextId: null,
              },
            ],
    })),
    references: [],
    calendars: [],
    events: [],
    folders: [],
  };
}
it.skipIf(process.env.PLUMB_PERFORMANCE !== "1")(
  "profiles derived data and calendar expansion",
  async () => {
    const data = fixture(10000);
    const calendar = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      ...Array.from(
        { length: 1000 },
        (_, i) =>
          "BEGIN:VEVENT\r\nUID:item" +
          i +
          "\r\nDTSTART:20261221T090000Z\r\nDTEND:20261221T093000Z\r\nRRULE:FREQ=DAILY;COUNT=3\r\nSUMMARY:Review " +
          i +
          "\r\nEND:VEVENT",
      ),
      "END:VCALENDAR",
    ].join("\r\n");
    invoke.mockImplementation(() =>
      Promise.resolve({ ...data, notes: data.notes.map((n) => ({ ...n })), snapshotToken: "1:1" }),
    );
    for (let sample = 0; sample < 5; sample++) {
      async function profile<T>(name: string, run: () => T) {
        const start = performance.now();
        const result = await run();
        console.log("PERF", name, (performance.now() - start).toFixed(2));
        return result;
      }
      const state = await profile("index", () => local.snapshot(ws));
      await profile("preview", () => state.notes.map((n) => summary(n, ws).preview));
      await profile("wiki", () => localWikiTargets(state.notes, []));
      const tasks = await profile("tasks", () => loadTasks({ spaceId: ws, today, view: "all", includeClosed: false }));
      expect(tasks.tasks).toHaveLength(100);
      const search = await profile("search", () =>
        loadNoteSearch(ws, "Marker172Z", new AbortController().signal, ws, ws, [{ id: ws, name: "Research" }]),
      );
      expect(search.regularNotes.map((n) => n.id)).toEqual(["172"]);
      expect(
        await profile("ics", () => {
          const doc = parseCalendarDocument(calendar, "UTC");
          expect(doc.seriesCount).toBe(1000);
          return doc.items.flatMap((item) =>
            expandCalendarItem(item, doc.timezones, "2026-12-21", "2026-12-24", "UTC"),
          );
        }),
      ).toHaveLength(3000);
    }
  },
  180000,
);
