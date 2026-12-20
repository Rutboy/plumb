import { expect, it } from "vitest";
import type { Folder, Note } from "@/model";
import { localWikiTargets } from "./wiki-note-targets";

const folder = (id: string, name: string, parentId: string | null = null, filter: string | null = null): Folder => ({
  id,
  name,
  parentId,
  filter,
});

const note = (id: string, title: string, folderId: string | null = null, patch: Partial<Note> = {}): Note => ({
  id,
  title,
  folderId,
  day: null,
  area: "notes",
  markdown: "",
  revision: 0,
  updatedAt: "",
  deletedAt: null,
  ...patch,
});

it("keeps duplicate titles addressable by folder and the selected local ID", () => {
  const wiki = localWikiTargets(
    [
      note("first", "Project", "research"),
      note("second", "Project", "office"),
      note("old", "Project", null, { deletedAt: "2026-01-01" }),
      note("template", "Project", null, { area: "templates" }),
    ],
    [folder("research", "Research"), folder("office", "Office", "research")],
  );
  expect(wiki.search("project")).toEqual([
    { id: "first", label: "Project", value: "Research/Project", context: "Research" },
    { id: "second", label: "Project", value: "Research/Office/Project", context: "Research / Office" },
  ]);
  expect(wiki.matches("research/office/project.md").map(({ id }) => id)).toEqual(["second"]);
  expect(wiki.matches("Project").map(({ id }) => id)).toEqual(["first", "second"]);
  expect(wiki.matches("Old title", "first").map(({ id }) => id)).toEqual(["first"]);
  expect(wiki.matches("Project", "removed")).toEqual([]);
  expect(wiki.matches("Project", "old")).toEqual([]);
  expect(wiki.matches("Project", "template")).toEqual([]);
  expect(localWikiTargets([note("a", "Project", null, { area: "archive" })], []).matches("Project", "a")).toHaveLength(
    1,
  );
});

it("separates journal dates from regular note titles", () => {
  const wiki = localWikiTargets([note("journal", "", null, { day: "2026-06-11" }), note("regular", "2026-06-11")], []);
  expect(wiki.search("2026-06-11")).toEqual([]);
  expect(wiki.search("2026-06-1")[0]?.value).toBe("2026-06-11.md");
  expect(wiki.matches("2026-06-11.md").map(({ id }) => id)).toEqual(["regular"]);
});

it("only creates in an existing, unambiguous regular folder", () => {
  const wiki = localWikiTargets(
    [],
    [
      folder("root", "Research"),
      folder("sub", "Office", "root"),
      folder("smart", "Smart", null, "#work"),
      folder("duplicate-a", "Same"),
      folder("duplicate-b", "Same"),
    ],
  );
  expect(wiki.destination("New idea.md", "root")).toEqual({ title: "New idea", folderId: "root" });
  expect(wiki.destination("Research / Office / New idea.md", null)).toEqual({ title: "New idea", folderId: "sub" });
  expect(wiki.destination("Smart/New idea", null)).toBeUndefined();
  expect(wiki.destination("Research/../New idea", null)).toBeUndefined();
  expect(wiki.destination("Same/New idea", null)).toBeUndefined();
});
