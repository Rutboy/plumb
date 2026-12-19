import { describe, expect, it } from "vitest";
import {
  appendTaskMarkdownBlock,
  parseMarkdownTasks,
  reconcileTaskBindings,
  removeTaskMarkdownBlock,
  setTaskMarkdownStatus,
  TaskMarkdownAnalysis,
  type TaskBindingSnapshot,
} from "@/lib/tasks/markdown";

function identityGenerator() {
  let next = 0;
  return () => `task-${++next}`;
}

function initial(markdown: string) {
  return reconcileTaskBindings([], markdown, { createId: identityGenerator() }).tasks;
}

describe("canonical Markdown task blocks", () => {
  it("reuses only the exact analyzed source and preserves identity reconciliation after a server rewrite", () => {
    const markdown = "- [ ] Same\n- [ ] Same\n";
    const analysis = new TaskMarkdownAnalysis(markdown);
    const parsed = analysis.tasksFor(markdown);
    const previous = initial(markdown);
    const bindings = previous.map(({ id, ordinal }) => ({ id, ordinal: 1 - ordinal }));
    expect(reconcileTaskBindings(previous, markdown, { bindings, analysis }).tasks.map((row) => row.id)).toEqual(
      previous.map((row) => row.id).reverse(),
    );
    expect(analysis.tasksFor(markdown)).toBe(parsed);
    const rewritten = markdown + "- [x] Generated\n";
    expect(analysis.tasksFor(rewritten)).toEqual(parseMarkdownTasks(rewritten));
    expect(analysis.tasksFor(markdown)).toBe(parsed);
    expect(parsed.map((task) => task.status)).toEqual(["OPEN", "OPEN"]);
  });
  it("treats editor empty-paragraph placeholders as empty task text and recognizes GFM tab markers", () => {
    const tasks = parseMarkdownTasks("- [ ] <br />\n- [-] <br />\n- [\t] Task\n");
    expect(tasks.map(({ text, status }) => [text, status])).toEqual([
      ["", "OPEN"],
      ["", "CANCELED"],
      ["Task", "OPEN"],
    ]);
    expect(setTaskMarkdownStatus("- [\t] Task\n", 0, "DONE")).toBe("- [x] Task\n");
  });
  it("recognizes open, done, canceled, ordered and empty tasks without modifying Markdown", () => {
    const source = "# День\n\n- [ ] Купить **кофе**\n- [x] Купить молоко\n- [-] Банк\n\n1. [X] Первый\n2. [ ]\n";
    const tasks = parseMarkdownTasks(source);
    expect(tasks.map(({ status, text, ordinal, depth }) => ({ status, text, ordinal, depth }))).toEqual([
      { status: "OPEN", text: "Купить кофе", ordinal: 0, depth: 0 },
      { status: "DONE", text: "Купить молоко", ordinal: 1, depth: 0 },
      { status: "CANCELED", text: "Банк", ordinal: 2, depth: 0 },
      { status: "DONE", text: "Первый", ordinal: 3, depth: 0 },
      { status: "OPEN", text: "", ordinal: 4, depth: 0 },
    ]);
    expect(setTaskMarkdownStatus(source, 2, "OPEN")).toBe(source.replace("[-] Банк", "[ ] Банк"));
  });

  it("ignores code, escaped brackets, inline examples and non-list text", () => {
    const source = "```md\n- [ ] Code\n```\n\n`- [x] Inline`\n\n- \\[ ] Literal\n\n[ ] paragraph\n\n- [x] Actual\n";
    expect(parseMarkdownTasks(source).map((task) => task.text)).toEqual(["Actual"]);
  });

  it("changes only the checkbox marker and keeps ordinary portable Markdown", () => {
    const source = "## Покупки\r\n\r\n* [ ] **Кофе** [магазин](https://example.com)\r\n  - ребёнок\r\n";
    const canceled = setTaskMarkdownStatus(source, 0, "CANCELED");
    expect(canceled).toBe(source.replace("[ ]", "[-]"));
    const done = setTaskMarkdownStatus(canceled, 0, "DONE");
    expect(done).toBe(source.replace("[ ]", "[x]"));
    expect(setTaskMarkdownStatus(done, 0, "OPEN")).toBe(source);
    expect(done).not.toMatch(/task:|<!--|[a-f\d]{8}-[a-f\d]{4}-/u);
  });

  it("rejects a stale marker position instead of changing a different task", () => {
    const source = "- [ ] First\n- [ ] Second\n";
    const first = parseMarkdownTasks(source)[0];
    expect(() => setTaskMarkdownStatus("Heading\n\n" + source, first, "DONE")).toThrow("stale");
    expect(() => setTaskMarkdownStatus(source, 99, "DONE")).toThrow("stale");
  });

  it("moves a whole logical item with children and leaves siblings valid", () => {
    const source =
      "# Original\n\n- [ ] Parent\n  continuation\n\n  - [ ] Child\n    child body\n  - normal child\n- [ ] Sibling\n\nTail\n";
    const tasks = parseMarkdownTasks(source);
    expect(tasks.map(({ depth, parentOrdinal }) => ({ depth, parentOrdinal }))).toEqual([
      { depth: 0, parentOrdinal: null },
      { depth: 1, parentOrdinal: 0 },
      { depth: 0, parentOrdinal: null },
    ]);
    const moved = removeTaskMarkdownBlock(source, tasks[0]);
    expect(moved.removedOrdinals).toEqual([0, 1]);
    expect(moved.markdown).toBe("# Original\n\n- [ ] Sibling\n\nTail\n");
    expect(moved.block).toBe("- [ ] Parent\n  continuation\n\n  - [ ] Child\n    child body\n  - normal child");
    const destination = appendTaskMarkdownBlock("# Target", moved.block);
    expect(destination).toBe("# Target\n\n" + moved.block + "\n");
    expect(parseMarkdownTasks(destination).map((task) => [task.text, task.depth])).toEqual([
      ["Parent\ncontinuation", 0],
      ["Child\nchild body", 1],
    ]);
  });

  it("promotes a moved nested task to root without orphaning its children", () => {
    const source = "- parent\n  - [ ] Child\n    - [ ] Grandchild\n  - sibling\n";
    const moved = removeTaskMarkdownBlock(source, 0);
    expect(moved.markdown).toBe("- parent\n  - sibling\n");
    expect(moved.block).toBe("- [ ] Child\n  - [ ] Grandchild");
    const destination = appendTaskMarkdownBlock("", moved.block);
    expect(parseMarkdownTasks(destination).map(({ depth, parentOrdinal }) => [depth, parentOrdinal])).toEqual([
      [0, null],
      [1, 0],
    ]);
  });

  it("extracts blockquote tasks without leaving quote prefixes in the destination", () => {
    const source = "> - [ ] Quoted\n>   - [ ] Child\n> - next\n";
    const moved = removeTaskMarkdownBlock(source, 0);
    expect(moved.markdown).toBe("> - next\n");
    expect(moved.block).toBe("- [ ] Quoted\n  - [ ] Child");
    expect(parseMarkdownTasks(appendTaskMarkdownBlock("", moved.block))).toHaveLength(2);
  });

  it("keeps blank blockquote separators portable when moving a quoted parent task", () => {
    const source = "> - [ ] Parent\n>\n>   - [ ] Child\n> - next\n";
    const moved = removeTaskMarkdownBlock(source, 0);
    expect(moved.block).toBe("- [ ] Parent\n\n  - [ ] Child");
    expect(parseMarkdownTasks(appendTaskMarkdownBlock("", moved.block)).map((task) => task.parentOrdinal)).toEqual([
      null,
      0,
    ]);
  });

  it("preserves destination CRLF bytes and separates adjacent prose", () => {
    const destination = "# Target\r\n\r\nText\r\n";
    expect(appendTaskMarkdownBlock(destination, "- [ ] Parent\n  - child")).toBe(
      destination + "\r\n- [ ] Parent\r\n  - child\r\n",
    );
    expect(() => appendTaskMarkdownBlock(destination, "- normal")).toThrow("task block");
  });
});

describe("stable task identity outside Markdown", () => {
  it("backfills once and is idempotent without rewriting source", () => {
    const source = "- [ ] First\n- [x] Second\n- [-] Third\n";
    const previous = initial(source);
    const reindexed = reconcileTaskBindings(previous, source, {
      createId: () => {
        throw new Error("unexpected create");
      },
    });
    expect(reindexed.tasks.map((task) => task.id)).toEqual(["task-1", "task-2", "task-3"]);
    expect(reindexed.removedIds).toEqual([]);
    expect(source).toBe("- [ ] First\n- [x] Second\n- [-] Third\n");
  });

  it("retains identity through entire-text edits, surrounding changes and status toggles", () => {
    const previous = initial("## Before\n\n- [ ] Buy coffee\n");
    const edited = reconcileTaskBindings(previous, "## Renamed\n\nSome surrounding paragraph\n\n- [-] Call the bank\n");
    expect(edited.tasks[0]).toMatchObject({ id: "task-1", text: "Call the bank", status: "CANCELED" });
    const reopened = reconcileTaskBindings(edited.tasks, "- [x] Call the bank\n");
    expect(reopened.tasks[0]).toMatchObject({ id: "task-1", status: "DONE" });
  });

  it("preserves distinct identities through reorder", () => {
    const previous = initial("- [ ] A\n- [ ] B\n- [ ] C\n");
    const next = reconcileTaskBindings(previous, "- [ ] C\n- [x] A\n- [ ] B\n");
    expect(next.tasks.map((task) => task.id)).toEqual(["task-3", "task-1", "task-2"]);
  });

  it("keeps two identical checkboxes separate and gives a copied checkbox a new identity", () => {
    const previous = initial("- [ ] Купить молоко\n- [ ] Купить молоко\n");
    const next = reconcileTaskBindings(previous, "- [ ] Купить молоко\n- [ ] Купить молоко\n- [ ] Купить молоко\n", {
      createId: () => "task-new",
    });
    expect(next.tasks.map((task) => task.id)).toEqual(["task-1", "task-2", "task-new"]);
  });

  it("uses editor bindings for identical siblings edited and reordered simultaneously", () => {
    const previous = initial("- [ ] Same\n- [ ] Same\n");
    const next = reconcileTaskBindings(previous, "- [ ] New text\n- [x] Same\n", {
      bindings: [
        { ordinal: 0, id: "task-2" },
        { ordinal: 1, id: "task-1" },
      ],
    });
    expect(next.tasks.map((task) => task.id)).toEqual(["task-2", "task-1"]);
  });

  it("retains new client UUIDs for offline autosave and never steals existing identities", () => {
    const previous = initial("- [ ] Same\n");
    const fresh = "19fc2d99-c125-45a0-90b8-caa0f10240bb";
    const next = reconcileTaskBindings(previous, "- [ ] Same\n- [ ] Same\n", {
      bindings: [
        { ordinal: 0, id: fresh },
        { ordinal: 1, id: "task-1" },
      ],
    });
    expect(next.tasks.map((task) => task.id)).toEqual([fresh, "task-1"]);
    expect(next.removedIds).toEqual([]);
  });

  it("supports explicit force-new hints for a pasted task", () => {
    const previous = initial("- [ ] Same\n");
    const next = reconcileTaskBindings(previous, "- [ ] Same\n- [ ] Same\n", {
      bindings: [
        { ordinal: 0, id: null },
        { ordinal: 1, id: "task-1" },
      ],
      createId: () => "copy",
    });
    expect(next.tasks.map((task) => task.id)).toEqual(["copy", "task-1"]);
  });

  it("removes task identity when checkbox becomes ordinary Markdown", () => {
    const previous = initial("- [ ] First\n- [ ] Second\n");
    const next = reconcileTaskBindings(previous, "- First\n- [ ] Second\n");
    expect(next.tasks.map((task) => task.id)).toEqual(["task-2"]);
    expect(next.removedIds).toEqual(["task-1"]);
  });

  it("matches persisted minimal snapshots when block text is not stored", () => {
    const previous: TaskBindingSnapshot[] = [{ id: "stable", ordinal: 0, text: "Before" }];
    const next = reconcileTaskBindings(previous, "- [ ] After\n");
    expect(next.tasks[0].id).toBe("stable");
  });

  it("rejects duplicate/invalid hints and identity-generator collisions", () => {
    const previous = initial("- [ ] A\n- [ ] B\n");
    const source = "- [ ] A\n- [ ] B\n";
    expect(() =>
      reconcileTaskBindings(previous, source, {
        bindings: [
          { ordinal: 0, id: "task-1" },
          { ordinal: 1, id: "task-1" },
        ],
      }),
    ).toThrow("repeated");
    expect(() =>
      reconcileTaskBindings(previous, source, {
        bindings: [
          { ordinal: 0, id: "task-1" },
          { ordinal: 0, id: "task-2" },
        ],
      }),
    ).toThrow("repeated");
    expect(() => reconcileTaskBindings(previous, source, { bindings: [{ ordinal: 5, id: "task-1" }] })).toThrow(
      "invalid",
    );
    expect(() => reconcileTaskBindings(previous, source + "- [ ] C\n", { createId: () => "task-1" })).toThrow(
      "duplicate",
    );
  });
});
