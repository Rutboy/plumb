import { describe, expect, it, vi } from "vitest";
import { Autosave, noteProjections } from "../src/autosave";
import { readRecovery, recoveryWriter } from "../src/recovery";
import type { WikiBinding, WikiRenameSave } from "../src/model";

describe("local note autosave", () => {
  it("retains a later draft after the first receipt and clears it only when the retry commits", async () => {
    const workspace = crypto.randomUUID();
    let acknowledge!: (revision: number) => void;
    const first = new Promise<number>((resolve) => {
      acknowledge = resolve;
    });
    const save = vi.fn().mockReturnValueOnce(first).mockRejectedValueOnce("database").mockResolvedValueOnce(2);
    const status = vi.fn();
    const session = new Autosave(
      "note",
      { title: "Test", markdown: "", revision: 0 },
      save,
      status,
      vi.fn(),
      recoveryWriter(workspace, "note"),
    );
    session.change({ markdown: "before" });
    const saving = session.flush();
    session.change({ markdown: "before and after" });
    acknowledge(1);
    await expect(saving).resolves.toBe(false);
    expect(status).not.toHaveBeenCalledWith("saved");
    expect(readRecovery(workspace)).toMatchObject({ title: "Test", markdown: "before and after" });
    await expect(session.flush()).resolves.toBe(true);
    expect(save.mock.calls[2][0]).toMatchObject({ revision: 1, markdown: "before and after" });
    expect(readRecovery(workspace)).toBeUndefined();
    expect(status).toHaveBeenLastCalledWith("saved");
  });

  it("still commits the note when the profile cannot store recovery text", async () => {
    const workspace = crypto.randomUUID();
    const save = vi.fn().mockResolvedValue(1);
    const unavailable = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Profile full", "QuotaExceededError");
    });
    try {
      const session = new Autosave(
        "note",
        { title: "", markdown: "", revision: 0 },
        save,
        vi.fn(),
        vi.fn(),
        recoveryWriter(workspace, "note"),
      );
      session.change({ markdown: "local" });
      expect(unavailable).toHaveBeenCalled();
      expect(readRecovery(workspace)).toBeUndefined();
      await expect(session.flush()).resolves.toBe(true);
      expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ markdown: "local" }), "");
    } finally {
      unavailable.mockRestore();
    }
  });

  it("prevents a delayed receipt from clearing another editor's recovery text", () => {
    const workspace = crypto.randomUUID();
    const previous = recoveryWriter(workspace, "old");
    const current = recoveryWriter(workspace, "new");
    previous({ title: "", markdown: "first" });
    current({ title: "", markdown: "second" });
    previous();
    expect(readRecovery(workspace)).toMatchObject({ id: "new", markdown: "second" });
    current();
    expect(readRecovery(workspace)).toBeUndefined();
  });

  it("starts a write within 500 ms of the first change even without a pause", async () => {
    vi.useFakeTimers();
    try {
      const save = vi.fn().mockResolvedValue(1);
      const draft = new Autosave("note", { title: "", markdown: "", revision: 0 }, save, vi.fn(), vi.fn());
      for (let i = 0; i < 5; i++) {
        draft.change({ title: String(i) });
        await vi.advanceTimersByTimeAsync(100);
      }
      expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: "4" }), "");
    } finally {
      vi.useRealTimers();
    }
  });

  it("serializes saves, preserving a new edit made during the previous write", async () => {
    let complete!: (revision: number) => void;
    const ongoing = new Promise<number>((resolve) => {
      complete = resolve;
    });
    const save = vi.fn().mockReturnValueOnce(ongoing).mockResolvedValueOnce(2);
    const committed = vi.fn();
    const draft = new Autosave("note", { title: "", markdown: "", revision: 0 }, save, vi.fn(), committed);
    draft.change({ title: "First" });
    const flushing = draft.flush();
    draft.change({ markdown: "Later #tag" });
    const second = draft.flush();
    complete(1);
    await expect(flushing).resolves.toBe(true);
    await expect(second).resolves.toBe(true);
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][0]).toMatchObject({ title: "First", markdown: "Later #tag", tags: ["tag"], revision: 1 });
    expect(committed).toHaveBeenLastCalledWith({ title: "First", markdown: "Later #tag" }, 2);
  });

  it("keeps a failed draft available for retry", async () => {
    const save = vi.fn().mockRejectedValueOnce("file").mockResolvedValueOnce(4);
    const status = vi.fn();
    const draft = new Autosave("note", { title: "", markdown: "", revision: 3 }, save, status, vi.fn());
    draft.change({ markdown: "Local content" });
    await expect(draft.flush()).resolves.toBe(false);
    expect(status).toHaveBeenLastCalledWith("error");
    await expect(draft.flush()).resolves.toBe(true);
    expect(save.mock.calls[0]).toEqual(save.mock.calls[1]);
  });

  it("accepts a rewritten self-link and preserves a later draft during its title save", async () => {
    let complete!: (value: WikiRenameSave) => void;
    const ongoing = new Promise<WikiRenameSave>((resolve) => {
      complete = resolve;
    });
    const save = vi.fn().mockReturnValueOnce(ongoing).mockResolvedValueOnce(2);
    const committed = vi.fn();
    const wikiBindings: WikiBinding[] = [{ kind: "WIKI", ordinal: 0, targetId: "note" }];
    const draft = new Autosave(
      "note",
      { title: "Old", markdown: "[[Old]]", revision: 0, wikiBindings },
      save,
      vi.fn(),
      committed,
    );
    draft.change({ title: "New" });
    const writing = draft.flush();
    draft.change({ markdown: "[[Old]] later text" });
    const receipt = { revision: 1, markdown: "[[New]]", wikiTarget: "New", sources: [] };
    complete(receipt);

    await expect(writing).resolves.toBe(true);
    expect(save.mock.calls[0][1]).toBe("Old");
    expect(save.mock.calls[1][1]).toBe("New");
    expect(committed).toHaveBeenNthCalledWith(1, { title: "New", markdown: "[[New]]", wikiBindings }, 1, receipt, {
      title: "New",
      markdown: "[[New]] later text",
      wikiBindings,
    });
    expect(save.mock.calls[1][0]).toMatchObject({ revision: 1, markdown: "[[New]] later text", wikiBindings });
  });

  it("projects links and tags without reinterpreting code", () => {
    expect(noteProjections("# Heading\n\n#work #work [[Project]] `#hidden [[other]]`")).toEqual({
      tags: ["work"],
      links: ["project"],
    });
  });

  it("saves and clears bindings without changing the existing Markdown bytes", async () => {
    const markdown = "[[Idea]]\r\n\r\n";
    const save = vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(2);
    const draft = new Autosave("note", { title: "", markdown, revision: 0 }, save, vi.fn(), vi.fn());
    const wikiBindings = [{ kind: "WIKI", ordinal: 0, targetId: "chosen" }] as const;
    draft.change({ wikiBindings: [...wikiBindings] });
    await expect(draft.flush()).resolves.toBe(true);
    draft.change({ wikiBindings: [{ ...wikiBindings[0] }] });
    await expect(draft.flush()).resolves.toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0]).toMatchObject({ markdown, wikiBindings });
    draft.change({ wikiBindings: [] });
    await expect(draft.flush()).resolves.toBe(true);
    expect(save.mock.calls[1][0]).toMatchObject({ markdown, wikiBindings: [], revision: 1 });
  });
});

it("serializes identity-only swaps and does not clear a newer draft on conflict or external refresh", async () => {
  const save = vi.fn().mockRejectedValueOnce("database").mockResolvedValueOnce(1);
  const pending = vi.fn();
  const n = {
    title: "",
    markdown: "- [ ] Milk\n- [ ] Milk",
    revision: 1,
    id: "note",
    updatedAt: "",
    day: null,
    deletedAt: null,
    folderId: null,
    area: "notes" as const,
  };
  const session = new Autosave(n.id, n, save, vi.fn(), vi.fn(), pending);
  session.change({}, ["b", "a"]);
  expect(await session.flush()).toBe(false);
  expect(await session.flush()).toBe(true);
  expect(save.mock.calls[1][2]).toEqual(["b", "a"]);
  session.change({ title: "mine" });
  session.pauseForConflict();
  const displayed = session.currentDraft;
  session.change({ markdown: "new input" });
  expect(await session.flush()).toBe(false);
  expect(session.acceptVersion({ ...n, revision: 2 })).toBe(false);
  expect(session.acceptVersion({ ...n, revision: 2 }, displayed)).toBe(false);
  expect(pending).toHaveBeenLastCalledWith(expect.objectContaining({ markdown: "new input" }));
  expect(session.acceptVersion({ ...n, revision: 2 }, session.currentDraft)).toBe(true);
  expect(await session.flush()).toBe(true);
  expect(save).toHaveBeenCalledTimes(2);
});

it("retries a recovery copy with the same UUID until its payload changes", () => {
  const workspace = crypto.randomUUID();
  const write = recoveryWriter(workspace, "missing");
  const draft = { title: "Mine", markdown: "first" };
  const id = write(draft);
  expect(write({ ...draft })).toBe(id);
  const changed = write({ ...draft, markdown: "new input" });
  expect(changed).not.toBe(id);
  expect(readRecovery(workspace)?.copyId).toBe(changed);
  write();
  expect(readRecovery(workspace)).toBeUndefined();
});
