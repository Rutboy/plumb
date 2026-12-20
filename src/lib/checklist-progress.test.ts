import { describe, expect, it } from "vitest";
import { getChecklistProgress } from "@/lib/checklist-progress";

describe("getChecklistProgress", () => {
  it("returns null when there are no task list items", () => {
    expect(getChecklistProgress("Сегодня был хороший день.")).toBeNull();
    expect(getChecklistProgress("- A\n- B")).toBeNull();
  });

  it("counts an entirely open checklist", () => {
    expect(getChecklistProgress("- [ ] A\n- [ ] B")).toEqual({
      total: 2,
      completed: 0,
      remaining: 2,
      ratio: 0,
    });
  });

  it("counts partial and completed checklists", () => {
    expect(getChecklistProgress("- [x] A\n- [ ] B\n- [x] C")).toEqual({
      total: 3,
      completed: 2,
      remaining: 1,
      ratio: 2 / 3,
    });
    expect(getChecklistProgress("- [x] A\n- [x] B")).toEqual({
      total: 2,
      completed: 2,
      remaining: 0,
      ratio: 1,
    });
  });

  it("accepts uppercase X and standard list markers", () => {
    expect(getChecklistProgress("- [X] A\n+ [ ] B\n1. [x] C")).toEqual({
      total: 3,
      completed: 2,
      remaining: 1,
      ratio: 2 / 3,
    });
  });

  it("ignores checkbox-like text in backtick and tilde fenced code blocks", () => {
    const markdown = [
      "```md",
      "- [x] example",
      "```",
      "~~~",
      "- [ ] another example",
      "~~~~",
      "> ```md",
      "> - [x] quoted example",
      "> ```",
    ].join("\n");
    expect(getChecklistProgress(markdown)).toBeNull();
  });

  it("ignores checkbox-like text in indented code blocks", () => {
    expect(getChecklistProgress("    - [x] code example\n\t- [ ] another example")).toBeNull();
  });

  it("counts nested task lists without treating code inside a list as tasks", () => {
    const markdown = [
      "- Parent",
      "      - [ ] indented code in the parent",
      "",
      "    - [x] Nested task",
      "",
      "    ```md",
      "    - [x] fenced example in the parent",
      "    ```",
      "",
      "    - [ ] Second nested task",
    ].join("\n");
    expect(getChecklistProgress(markdown)).toEqual({
      total: 2,
      completed: 1,
      remaining: 1,
      ratio: 1 / 2,
    });
  });

  it("resumes counting after an unclosed fence leaves its container", () => {
    expect(getChecklistProgress(["> ```md", "> - [x] quoted example", "- [ ] real task"].join("\n"))).toEqual({
      total: 1,
      completed: 0,
      remaining: 1,
      ratio: 0,
    });

    expect(
      getChecklistProgress(["- Parent", "    ```md", "    - [x] nested example", "- [X] real task"].join("\n")),
    ).toEqual({ total: 1, completed: 1, remaining: 0, ratio: 1 });
  });

  it("aggregates task lists from different parts of a mixed note", () => {
    const markdown = [
      "# План",
      "",
      "- [x] Утро",
      "- обычный пункт",
      "",
      "> Итоги",
      "",
      "  - [ ] День",
      "  - [X] Вечер",
    ].join("\n");
    expect(getChecklistProgress(markdown)).toEqual({
      total: 3,
      completed: 2,
      remaining: 1,
      ratio: 2 / 3,
    });
  });
});
