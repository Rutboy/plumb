import { describe, expect, it, vi } from "vitest";
import { Autosave, noteProjections } from "../src/autosave";
import type { WikiBinding, WikiRenameSave } from "../src/model";

describe("local note autosave", () => {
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
