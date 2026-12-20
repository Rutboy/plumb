import { beforeEach, expect, it, vi } from "vitest";
import { local } from "../src/platform";
import type { Mutation, Note } from "../src/model";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));

const note = (fields: Pick<Note, "id"> & Partial<Note>): Note => ({
  title: "Plan",
  markdown: "",
  folderId: null,
  day: null,
  revision: 1,
  updatedAt: "",
  deletedAt: null,
  area: "notes",
  ...fields,
});
const binding = { kind: "WIKI", ordinal: 0, targetId: "target" } as const;
const target = note({ id: "target", markdown: "[[Plan|self]]", wikiBindings: [binding] });
const source = note({ id: "source", markdown: "💬 [[Plan|alias]]", wikiBindings: [binding] });
const change: Extract<Mutation, { kind: "saveNote" }> = {
  kind: "saveNote",
  id: "target",
  revision: 1,
  title: "Strategy",
  markdown: target.markdown,
  tags: [],
  links: ["plan"],
  wikiBindings: [binding],
};

beforeEach(() => invoke.mockReset());

it("replans stale incoming links while retaining the target CAS and preserving later source edits", async () => {
  invoke
    .mockResolvedValueOnce({ wikiRenameToken: "first", notes: [target, source], folders: [] })
    .mockRejectedValueOnce("conflict")
    .mockResolvedValueOnce({
      wikiRenameToken: "second",
      notes: [target, { ...source, markdown: "`code` 💬 [[Plan|alias]] later", revision: 2 }],
      folders: [],
    })
    .mockResolvedValueOnce(2);
  const saved = await local.saveNote("space", change, "Plan");
  expect(saved).toMatchObject({
    revision: 2,
    markdown: "[[Strategy|self]]",
    wikiTarget: "Strategy",
    sources: [{ id: "source", markdown: "`code` 💬 [[Strategy|alias]] later", revision: 3 }],
  });
  expect(invoke.mock.calls[3][1]).toMatchObject({
    workspace: "space",
    mutation: {
      revision: 1,
      markdown: "[[Strategy|self]]",
      wikiRename: {
        token: "second",
        sources: [
          {
            id: "source",
            revision: 2,
            links: ["strategy"],
            edits: [{ ordinal: 0, from: 12, expected: "[[Plan|alias]]", replacement: "[[Strategy|alias]]" }],
          },
        ],
      },
    },
  });
});

it("does not submit a rename when the target's revision was changed elsewhere", async () => {
  invoke.mockResolvedValueOnce({ wikiRenameToken: "fresh", notes: [{ ...target, revision: 2 }, source], folders: [] });
  await expect(local.saveNote("space", change, "Plan")).rejects.toBe("conflict");
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("confirms a lost receipt only against the exact reread, including task metadata", async () => {
  const request = { ...change, title: target.title, taskEpoch: 3, checklist: [] };
  const committed = { ...target, revision: 2, taskEpoch: 3, checklist: [] };
  invoke.mockRejectedValueOnce("lost").mockResolvedValueOnce({ notes: [committed] });
  await expect(local.saveNote("space", request, target.title)).resolves.toBe(2);
  for (const mismatch of [
    { revision: 3 },
    { markdown: "other" },
    { checklist: [{ id: "other" }] },
    { taskEpoch: 5 },
    { wikiBindings: [] },
  ]) {
    invoke.mockRejectedValueOnce("lost").mockResolvedValueOnce({ notes: [{ ...committed, ...mismatch }] });
    await expect(local.saveNote("space", request, target.title)).rejects.toBe("lost");
  }
});

it("reads back a commit when the IPC promise never settles", async () => {
  vi.useFakeTimers();
  try {
    invoke.mockReturnValueOnce(new Promise(() => {})).mockResolvedValueOnce({ notes: [{ ...target, revision: 2 }] });
    const result = local.saveNote("space", { ...change, title: target.title }, target.title);
    await vi.advanceTimersByTimeAsync(15000);
    await expect(result).resolves.toBe(2);
  } finally {
    vi.useRealTimers();
  }
});

it("repairs missing and stale references from the canonical text", async () => {
  const original = { ...target, markdown: "[[Project]] #work" };
  invoke
    .mockResolvedValueOnce({ notes: [original], references: [{ noteId: target.id, kind: "tag", value: "obsolete" }] })
    .mockResolvedValueOnce(null);
  const result = await local.snapshot("repair");
  expect(invoke.mock.calls[1][1].mutation).toEqual({
    kind: "repairReferences",
    id: target.id,
    revision: 1,
    tags: ["work"],
    links: ["project"],
  });
  expect(result.notes).toEqual([original]);
  expect(result.references.map((r) => r.value)).toEqual(["work", "project"]);
});
