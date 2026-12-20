import { describe, expect, it } from "vitest";
import {
  descendantFolderIds,
  firstRegularNoteId,
  folderDisplayPaths,
  sortedFolderChildren,
  sortedNoteChildren,
} from "@/lib/regular-note-tree";

const folders = [
  { id: "work", parentId: null, name: "Работа" },
  { id: "project", parentId: "work", name: "КакДела" },
  { id: "archive-10", parentId: null, name: "Архив 10" },
  { id: "archive-2", parentId: null, name: "Архив 2" },
];

const notes = [
  { id: "root-note", folderId: null, title: "Быстрая" },
  { id: "backlog", folderId: "project", title: "Бэклог" },
  { id: "ideas", folderId: "project", title: "Идеи" },
];

describe("regular note tree", () => {
  it("sorts folders and notes predictably inside each level", () => {
    expect(sortedFolderChildren(folders, null).map((folder) => folder.id)).toEqual(["archive-2", "archive-10", "work"]);
    expect(sortedNoteChildren(notes, "project").map((note) => note.id)).toEqual(["backlog", "ideas"]);
  });

  it("keeps folders before root notes when choosing the first note", () => {
    expect(firstRegularNoteId(folders, notes)).toBe("backlog");
  });

  it("finds descendants and human-readable paths at any depth", () => {
    expect([...descendantFolderIds(folders, "work")]).toEqual(["work", "project"]);
    expect(folderDisplayPaths(folders).get("project")).toBe("Работа / КакДела");
  });
});
