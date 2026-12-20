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
