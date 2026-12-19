import { describe, expect, it, vi } from "vitest";
import { Autosave, noteProjections } from "../src/autosave";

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

  it("projects links and tags without reinterpreting code", () => {
    expect(noteProjections("# Heading\n\n#work #work [[Project]] `#hidden [[other]]`")).toEqual({
      tags: ["work"],
      links: ["project"],
    });
  });
});
