import { beforeEach, expect, it, vi } from "vitest";
import { conflictWikiMarkdown, wikiTreeSources } from "@/lib/connections-rename";
import { noteProjections } from "@/autosave";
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

const original = note({ ...source, title: "Source", markdown: "[[Old/Plan|План]]" });
const stored = { ...original, revision: 2, markdown: "[[New/Plan|План]]" };
const tree = {
  notes: [stored, { ...target, folderId: "new" }, note({ id: "sibling", folderId: "old" })],
  folders: [
    { id: "new", name: "New", parentId: null, filter: null },
    { id: "old", name: "Old", parentId: null, filter: null },
  ],
};

it("keeps local edits and the moved UUID even when a sibling now owns the old path", () => {
  const draft = { ...original, markdown: original.markdown + "\n\nмой текст #tag" };
  const result = conflictWikiMarkdown(original, draft, stored, tree);
  expect(result).toBe("[[New/Plan|План]]\n\nмой текст #tag");
  expect(noteProjections(result)).toEqual({ links: ["new/plan"], tags: ["tag"] });
  expect(original.markdown).toBe("[[Old/Plan|План]]");
  expect(draft.wikiBindings).toEqual([binding]);
});

it("tracks multiple reordered occurrences, retaining edited aliases, empty aliases, GFM and literal code", () => {
  const markdown =
    "[[Other]]\r\n- [ ] [[Old/Plan|  мой план  ]] [[Old/Plan|]]\r\n\r\n| a |\r\n| --- |\r\n| [[Old/Plan\\| table ]] |";
  const literal = "\r\n\r\n" + String.fromCharCode(96) + "[[Old/Plan]]" + String.fromCharCode(96);
  const draft = {
    ...original,
    markdown: markdown + literal,
    wikiBindings: [1, 2, 3].map((ordinal) => ({ ...binding, ordinal })),
  };
  const base = {
    ...original,
    markdown: original.markdown.repeat(3),
    wikiBindings: [0, 1, 2].map((ordinal) => ({ ...binding, ordinal })),
  };
  expect(conflictWikiMarkdown(base, draft, stored, tree)).toBe(markdown.replaceAll("Old/", "New/") + literal);
});

it.each([
  ["deleted", "plain text", []],
  ["converted", "[План](https://example.test)", []],
  ["unbound", original.markdown, []],
  ["rebound to the other Plan", original.markdown, [{ ...binding, targetId: "sibling" }]],
  ["typed a different path", "[[Other/Plan|План]]", [binding]],
  ["replaced with a date", "[[2027-01-21]]", [binding]],
] as const)("does not revive the original target when the user %s", (_, markdown, bindings) => {
  const draft = { ...original, markdown, wikiBindings: [...bindings] };
  expect(conflictWikiMarkdown(original, draft, stored, tree)).toBe(markdown);
});

it("uses the current nested path even after the saved writer removed the binding, but skips unavailable UUIDs", () => {
  const base = { ...original, markdown: "[[Plan]]" };
  const remote = { ...stored, markdown: "deleted", wikiBindings: [] };
  const nested = { ...tree, folders: [{ ...tree.folders[0], parentId: "old" }, tree.folders[1]] };
  expect(conflictWikiMarkdown(base, base, remote, nested)).toBe("[[Old/New/Plan]]");
  expect(conflictWikiMarkdown(base, base, remote, { ...tree, notes: [tree.notes[2]] })).toBe("[[Plan]]");
  expect(conflictWikiMarkdown(original, original, { ...stored, area: "templates" }, tree)).toBe(original.markdown);
});

it("accounts for the chosen title, a renamed target and intentional qualified paths", () => {
  const single = { ...tree, notes: [stored, tree.notes[1]] };
  const short = { ...stored, markdown: "[[Plan|План]]" };
  expect(conflictWikiMarkdown(original, { ...original, title: "Plan" }, short, single)).toBe(stored.markdown);
  expect(conflictWikiMarkdown(stored, stored, stored, single)).toBe(stored.markdown);
  const renamed = { ...single, notes: [stored, { ...tree.notes[1], title: "Strategy" }] };
  expect(conflictWikiMarkdown(original, original, { ...stored, markdown: "[[Strategy]]" }, renamed)).toBe(
    "[[Strategy|План]]",
  );
});

it("does not refresh the conflict tree token behind an explicitly chosen title", async () => {
  invoke.mockResolvedValueOnce({ wikiRenameToken: "later", notes: [target], folders: [] });
  await expect(local.saveNote("space", { ...change, expectedWikiToken: "compared" }, target.title)).rejects.toBe(
    "conflict",
  );
  expect(invoke).toHaveBeenCalledTimes(1);
});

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

// KakDela lib/connections-rename.integration.test.ts, nested Archive and Journal.
it("patches each source once across nested folder changes, aliases, date files and GFM", () => {
  const folders = [
    { id: "parent", parentId: null, name: "Work", filter: null },
    { id: "nested", parentId: "parent", name: "Team", filter: null },
    { id: "new", parentId: null, name: "New", filter: null },
  ];
  const body =
    "🙂\r\n- [ ] [[Work/Team/Plan|Alias]]\r\n\r\n| Links |\r\n| --- |\r\n| [[Work/Team/Plan\\|Table]] |\r\n\r\n[[Work/Team/2027-01-21]] " +
    String.fromCharCode(96) +
    "[[Work/Team/Plan]]" +
    String.fromCharCode(96);
  const links = [binding, { ...binding, ordinal: 1 }, { ...binding, ordinal: 2, targetId: "date" }];
  const notes = [
    note({ id: "target", folderId: "nested" }),
    note({ id: "duplicate" }),
    note({ id: "date", folderId: "nested", title: "2027-01-21 " }),
    ...[
      note({ id: "archive", area: "archive" }),
      note({ id: "journal", day: "2027-02-01" }),
      note({ id: "template", area: "templates" }),
      note({ id: "trash", deletedAt: "now" }),
    ].map((n) => ({ ...n, markdown: body, wikiBindings: links })),
    note({ id: "opaque", markdown: "[[Plan]]", wikiBindings: [{ ...binding, targetId: "alias" }] }),
  ];
  const snapshot = { notes, folders };
  const renamed = wikiTreeSources(snapshot, { kind: "folder", ...folders[0], name: "Teamwork" });
  expect(renamed.map((s) => s.id)).toEqual(["archive", "journal"]);
  for (const s of renamed) {
    expect(s.edits).toHaveLength(3);
    expect(s.markdown).toBe(
      body.replaceAll("Work/Team/", "Teamwork/Team/").replace("Teamwork/Team/Plan]]", "Work/Team/Plan]]"),
    );
  }
  expect(wikiTreeSources(snapshot, { kind: "moveFolder", id: "parent", parentId: "new" })[0].markdown).toContain(
    "[[New/Work/Team/Plan|Alias]]",
  );
  expect(wikiTreeSources(snapshot, { kind: "moveNote", id: "target", folderId: "new" })[0].markdown).toContain(
    "[[New/Plan\\|Table]]",
  );
  expect(wikiTreeSources(snapshot, { kind: "moveNote", id: "date", folderId: null })[0].markdown).toContain(
    "[[2027-01-21.md]]",
  );
});
it("replans stale tree edits and never requests cross-workspace rewrites", async () => {
  const folder = { id: "f", parentId: null, name: "A", filter: null };
  const snapshot = { notes: [{ ...target, folderId: "f" }, source], folders: [folder], wikiRenameToken: "1" };
  invoke
    .mockResolvedValueOnce(snapshot)
    .mockRejectedValueOnce("conflict")
    .mockResolvedValueOnce({
      ...snapshot,
      wikiRenameToken: "2",
      notes: [snapshot.notes[0], { ...source, markdown: "changed " + source.markdown, revision: 7 }],
    })
    .mockResolvedValueOnce(null);
  await local.mutate("space", { kind: "folder", ...folder, name: "B" });
  expect(invoke.mock.calls[3][1].mutation.wikiRename).toMatchObject({
    token: "2",
    sources: expect.arrayContaining([expect.objectContaining({ id: "source", revision: 7 })]),
  });
  invoke.mockResolvedValueOnce(null);
  await local.mutate("space", { kind: "moveFolder", id: "f", parentId: null, destination: "other" });
  expect(invoke.mock.calls[4][1].mutation.wikiRename).toBeUndefined();
});
it("requires both the selected note and rejected history snapshot to acknowledge a lost conflict receipt", async () => {
  const request = {
    kind: "keepSaved" as const,
    id: target.id,
    revision: 1,
    taskEpoch: 0,
    markdown: "draft",
    title: "mine",
    wikiBindings: [],
  };
  const stored = { ...target, revision: 3 };
  invoke
    .mockRejectedValueOnce("lost")
    .mockResolvedValueOnce({ notes: [stored] })
    .mockResolvedValueOnce(request);
  await expect(local.keepSaved("space", target, request)).resolves.toBe(3);
  invoke
    .mockRejectedValueOnce("lost")
    .mockResolvedValueOnce({ notes: [stored] })
    .mockResolvedValueOnce({ ...request, markdown: "other" });
  await expect(local.keepSaved("space", target, request)).rejects.toBe("lost");
});

it("recognizes a lost identity-only receipt only with the new epoch and exact UUID order", async () => {
  const entry = {
    id: crypto.randomUUID(),
    plannedDate: null,
    occurrenceDate: null,
    seriesId: null,
    recurrence: null,
    nextId: null,
  };
  const change = {
    kind: "saveNote" as const,
    id: target.id,
    revision: 1,
    taskEpoch: 3,
    markdown: "- [ ] Milk\n- [ ] Milk",
    title: target.title,
    tags: [],
    links: [],
    checklist: [entry, { ...entry, id: crypto.randomUUID() }],
    wikiBindings: [],
  };
  invoke.mockRejectedValueOnce("lost").mockResolvedValueOnce({ notes: [{ ...change, taskEpoch: 4 }] });
  await expect(local.saveNote("s", change, change.title)).resolves.toBe(1);
  invoke
    .mockRejectedValueOnce("lost")
    .mockResolvedValueOnce({ notes: [{ ...change, taskEpoch: 4, checklist: [...change.checklist].reverse() }] });
  await expect(local.saveNote("s", change, change.title)).rejects.toBe("lost");
  invoke.mockRejectedValueOnce("lost").mockResolvedValueOnce({ notes: [change] });
  await expect(local.saveNote("s", change, change.title)).rejects.toBe("lost");
});
