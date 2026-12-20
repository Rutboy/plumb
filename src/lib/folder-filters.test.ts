import { describe, expect, it } from "vitest";
import {
  EMPTY_FOLDER_FILTERS,
  filteredInsertionBeforeId,
  folderFilterOptions,
  folderFiltersSchema,
  matchesFolderFilters,
  toggleFolderFilter,
} from "./folder-filters";

const note = {
  tags: [
    { normalized: "работа/проект", display: "Работа/Проект" },
    { normalized: "идея", display: "Идея" },
  ],
  mentions: [
    { identity: "member:ann", display: "Анна" },
    { identity: "text:борис", display: "Борис" },
  ],
};
describe("folder filters", () => {
  it.each([
    [[], [], true],
    [["работа"], [], true],
    [["работ"], [], false],
    [["нет", "идея"], [], true],
    [[], ["member:ann"], true],
    [[], ["text:анна"], false],
    [[], ["text:борис", "member:other"], true],
    [["работа"], ["text:борис"], true],
    [["идея"], ["member:other"], false],
    [["нет"], ["member:ann"], false],
  ])("combines tag OR, mention OR and group AND: %j / %j", (tags, mentions, result) => {
    expect(matchesFolderFilters(note, { tags: tags as string[], mentions: mentions as string[] })).toBe(result);
  });
  it("does not depend on display names or missing optimistic metadata", () => {
    expect(
      matchesFolderFilters(
        { ...note, mentions: [{ identity: "member:ann", display: "Другое имя" }] },
        { tags: [], mentions: ["member:ann"] },
      ),
    ).toBe(true);
    expect(matchesFolderFilters({}, EMPTY_FOLDER_FILTERS)).toBe(true);
    expect(matchesFolderFilters({}, { tags: ["идея"], mentions: [] })).toBe(false);
  });
  it("normalizes and deduplicates values at the system boundary", () => {
    expect(
      folderFiltersSchema.parse({
        tags: ["Работа/Проект", "работа/проект"],
        mentions: ["text:АННА", "text:анна", "member:ann"],
      }),
    ).toEqual({ tags: ["работа/проект"], mentions: ["text:анна", "member:ann"] });
    for (const input of [
      { tags: ["../x"], mentions: [] },
      { tags: [], mentions: ["@name"] },
      { tags: [], mentions: ["member:"] },
      { ...EMPTY_FOLDER_FILTERS, userId: "foreign" },
    ])
      expect(folderFiltersSchema.safeParse(input).success).toBe(false);
  });
  it("toggles one value without replacing the other group", () => {
    const filters = { tags: ["идея"], mentions: ["member:ann"] };
    expect(toggleFolderFilter(filters, "tags", "работа")).toEqual({ ...filters, tags: ["идея", "работа"] });
    expect(toggleFolderFilter(filters, "mentions", "member:ann")).toEqual({ tags: ["идея"], mentions: [] });
  });
  it("builds a unique catalog from all supplied folder notes, preserving member identities", () => {
    const options = folderFilterOptions([
      note,
      note,
      {
        mentions: [
          { identity: "text:анна", display: "Анна" },
          { identity: "member:other", display: "Анна" },
        ],
      },
    ]);
    expect(options.tags).toHaveLength(2);
    expect(options.mentions).toHaveLength(4);
  });
  it.each([
    [["h0", "a", "h1", "b", "h2"], ["a", "b"], null, "a", "h2"],
    [["h0", "a", "h1", "b", "h2"], ["a", "b"], "a", "b", "a"],
    [["a", "b", "h"], ["a", "b"], null, "external", "h"],
    [["h0", "h1"], [], null, "external", null],
    [["a", "b"], ["a", "b"], null, "a", null],
  ])("resolves visible insertion against the full order: %j", (full, visible, before, moving, expected) => {
    expect(
      filteredInsertionBeforeId(full as string[], visible as string[], before as string | null, moving as string),
    ).toBe(expected);
  });
});
