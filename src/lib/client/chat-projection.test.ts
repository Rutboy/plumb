import { it, expect, vi } from "vitest";
import { parseDateKey } from "@/lib/date";
import { project } from "./chat-projection";
import { local } from "@/platform";
import type { Snapshot } from "@/model";

vi.mock("@/platform", () => ({ uuid: () => crypto.randomUUID(), local: { snapshot: vi.fn(), mutate: vi.fn() } }));
it("preserves the registered task and wiki binding when a journal task moves", async () => {
  const data = {
    notes: [
      {
        id: "source",
        day: "2026-03-28",
        revision: 2,
        taskEpoch: 3,
        area: "notes",
        title: "",
        markdown: "- [ ] Launch [[Plan]]",
        checklist: [
          { id: "task", plannedDate: null, recurrence: null, seriesId: null, occurrenceDate: null, nextId: null },
        ],
        wikiBindings: [{ kind: "WIKI", ordinal: 0, targetId: "plan" }],
      },
    ],
  } as unknown as Snapshot;
  vi.mocked(local.snapshot).mockResolvedValue(data);
  const changes = await project({
    kind: "task",
    ticket: "test",
    spaceId: "local",
    noteId: "source",
    taskId: "task",
    change: { action: "schedule", plannedDate: parseDateKey("2026-03-29") },
  });
  expect(changes).toMatchObject([
    { id: "source", markdown: "", checklist: [], revision: 2, epoch: 3 },
    { day: "2026-03-29", create: true, checklist: [{ id: "task" }], wikiBindings: [{ targetId: "plan" }] },
  ]);
  expect(local.mutate).not.toHaveBeenCalled();
});
it("uses the calendar's local day over a DST boundary", async () => {
  expect(
    await project({
      kind: "calendar",
      ticket: "test",
      data: [{ series: [], slots: [] }],
      zone: "Europe/Berlin",
      from: "2026-03-29",
      to: "2026-03-29",
    }),
  ).toMatchObject({ timeMin: "2026-03-28T23:00:00.000Z", timeMax: "2026-03-29T22:00:00.000Z" });
});
it("rejects a wiki binding rewrite before preparation", async () => {
  await expect(project({ kind: "markdown", ticket: "test", before: "[[A]]", markdown: "[[B]]" })).rejects.toThrow(
    "conflict",
  );
});
