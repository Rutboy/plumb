import { describe, expect, it } from "vitest";
import type { Note } from "@/model";
import {
  renamedWikiTarget,
  replaceBoundWikiTargets,
  resolveAuthoredWikiBindings,
  wikiRenameSource,
} from "./connections-rename";
import { markdownStructure } from "./markdown-structure";
import { findWikiLinks } from "./wiki-links";

describe("bound wiki rename serialization", () => {
  it("keeps the GFM table escape layer and preserves the alias and cell structure", () => {
    const markdown = "| Ссылка | Контекст |\n| --- | --- |\n| [[План\\|Подпись]] | Обсудить |\n";
    expect(findWikiLinks(markdown)).toMatchObject([{ ordinal: 0, target: "План", alias: "Подпись", inTable: true }]);
    const renamed = replaceBoundWikiTargets(markdown, new Set([0]), "Стратегия");
    expect(renamed).toBe("| Ссылка | Контекст |\n| --- | --- |\n| [[Стратегия\\|Подпись]] | Обсудить |\n");
    expect(findWikiLinks(renamed)).toMatchObject([{ target: "Стратегия", alias: "Подпись", inTable: true }]);
    expect(markdownStructure(renamed).tableCells).toHaveLength(markdownStructure(markdown).tableCells.length);
  });

  it("keeps plain wiki aliases unescaped and touches only selected occurrences", () => {
    const markdown = "[[План|Подпись]] и [[План|Другая]]\n`[[План|Пример]]`";
    const renamed = replaceBoundWikiTargets(markdown, new Set([0]), "Стратегия");
    expect(renamed).toBe("[[Стратегия|Подпись]] и [[План|Другая]]\n`[[План|Пример]]`");
    expect(findWikiLinks(renamed)).toMatchObject([
      { target: "Стратегия", alias: "Подпись" },
      { target: "План", alias: "Другая" },
    ]);
  });
});

const note = (fields: Partial<Note>): Note => ({
  id: "target",
  title: "План",
  markdown: "",
  folderId: null,
  day: null,
  revision: 1,
  updatedAt: "",
  deletedAt: null,
  area: "notes",
  ...fields,
});

it("preserves Unicode prefixes, line endings, tasks, unrelated bindings and date links across a local rewrite", () => {
  const markdown = "🙂\r\n- [ ] [[План|Подпись]] и [[План]]\r\n\r\n[[2026-03-01]]\r\n";
  const source = note({
    markdown,
    wikiBindings: [
      { kind: "WIKI", ordinal: 0, targetId: "target" },
      { kind: "WIKI", ordinal: 1, targetId: "other" },
    ],
  });
  const changes = wikiRenameSource(source, "target", "Стратегия")!;
  expect(changes.markdown).toBe("🙂\r\n- [ ] [[Стратегия|Подпись]] и [[План]]\r\n\r\n[[2026-03-01]]\r\n");
  expect(changes.edits).toHaveLength(1);
  const [{ from, to, expected }] = changes.edits;
  expect(new TextDecoder().decode(new TextEncoder().encode(markdown).slice(from, to))).toBe(expected);
  expect(wikiRenameSource({ ...source, area: "templates" }, "target", "Стратегия")).toBeUndefined();
  expect(wikiRenameSource({ ...source, deletedAt: "now" }, "target", "Стратегия")).toBeUndefined();
});

it("chooses a portable folder path when a renamed target has the same title as an archive note", () => {
  const target = note({ folderId: "folder" });
  const snapshot = {
    notes: [target, note({ id: "other", title: "Стратегия", area: "archive" })],
    folders: [
      { id: "folder", name: "Проекты", parentId: "parent", filter: null },
      { id: "parent", name: "Работа", parentId: null, filter: null },
    ],
  };
  expect(renamedWikiTarget(snapshot, target, "Стратегия")).toBe("Работа/Проекты/Стратегия");
  expect(renamedWikiTarget(snapshot, { ...target, folderId: null }, "2026-03-01")).toBe("2026-03-01.md");
});

it("binds exact unique authored targets without replacing stale UUIDs or guessing duplicates", () => {
  const markdown = "[[Unique]] [[Duplicate]] [[Old]] [[2026-03-01]] [[Archived]] [[Template]]";
  const existing = [{ kind: "WIKI" as const, ordinal: 2, targetId: "deleted-original" }];
  const snapshot = {
    folders: [],
    notes: [
      note({ id: "unique", title: "Unique" }),
      note({ id: "first", title: "Duplicate" }),
      note({ id: "second", title: "Duplicate", area: "archive" }),
      note({ id: "replacement", title: "Old" }),
      note({ id: "literal-date-title", title: "2026-03-01" }),
      note({ id: "archive", title: "Archived", area: "archive" }),
      note({ id: "template", title: "Template", area: "templates" }),
    ],
  };
  expect(resolveAuthoredWikiBindings(markdown, existing, snapshot)).toEqual([
    { kind: "WIKI", ordinal: 0, targetId: "unique" },
    ...existing,
    { kind: "WIKI", ordinal: 4, targetId: "archive" },
  ]);
});
