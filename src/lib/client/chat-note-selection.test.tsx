import { setLanguage } from "@/i18n";
setLanguage("ru");
import { cleanup, render, screen } from "@testing-library/react";
import { fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Root } from "mdast";
import { ChatMarkdown } from "@/components/chat/chat-markdown";
import { captureChatNoteSelection, readChatNoteSelection } from "./chat-note-selection";
import { chatNoteMarkdown, prepareChatNoteMarkdown, publicChatNoteLink } from "@/lib/ai/chat/note-markdown";

afterEach(() => {
  cleanup();
  window.getSelection()?.removeAllRanges();
});
function fixture(markdown: string) {
  const { container } = render(
    <div data-answer-text data-message-id="one">
      <ChatMarkdown text={markdown} />
    </div>,
  );
  return container.querySelector<HTMLElement>(".ProseMirror")!;
}
function capture(
  root: HTMLElement,
  start: Node = root,
  startOffset = 0,
  end: Node = root,
  endOffset = root.childNodes.length,
) {
  const range = document.createRange();
  range.setStart(start, startOffset);
  range.setEnd(end, endOffset);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  return captureChatNoteSelection(root, selection);
}
function leaf(root: Element, selector: string) {
  return root.querySelector(selector)!.firstChild!;
}
describe("native answer Range to Markdown", () => {
  it.each([1, 2, 3, 4, 5, 6])("retains partial H%i without unselected text", (depth) => {
    const root = fixture(`${"#".repeat(depth)} before selected after`);
    const text = leaf(root, `h${depth} span:nth-child(2)`);
    const saved = capture(root, text, 0, text, 8)!;
    expect(saved.markdown).toBe(`${"#".repeat(depth)} selected`);
  });
  it("retains inline marks, hard breaks, public partial links and Unicode", () => {
    const root = fixture("**Жирный** и *курсив* ~~старый~~  \n[emoji 👩🏽‍💻 😀](https://example.org/path?q=1)");
    const all = capture(root)!;
    expect(all.markdown).toContain("**Жирный**");
    expect(all.markdown).toContain("*курсив*");
    expect(all.markdown).toContain("~~старый~~");
    expect(all.markdown).toContain("👩🏽‍💻 😀");
    expect(all.markdown).toContain("https://example.org/path?q=1");
    const link = leaf(root, "a");
    const part = capture(root, link, 6, link, 13)!;
    expect(part.markdown).toContain("https://example.org/path?q=1");
    expect(part.text.trim()).toBe("👩🏽‍💻");
    expect(part.markdown).not.toContain("emoji");
    expect(part.markdown).not.toContain("😀");
  });
  it("keeps nested tasks, ordered offsets and quotes", () => {
    const root = fixture("7. first\n8. **second**\n\n- [x] done\n  - nested\n- [ ] later\n\n> quote\n>\n> more");
    const all = capture(root)!;
    expect(all.markdown).toContain("7. first");
    expect(all.markdown).toMatch(/- \[x\] (?:&#x20;)?done/);
    expect(all.markdown).toMatch(/- \[ \] (?:&#x20;)?later/);
    expect(all.markdown).toContain("  - nested");
    expect(all.markdown).toContain("> quote");
    const strong = leaf(root, "ol strong span");
    expect(capture(root, strong, 0, strong, 6)!.markdown).toBe("8. **second**");
  });
  it("copies only code body, retains its language and chooses safe fences", () => {
    const root = fixture('```ts\nconst a = "```";\nconst b = "😀";\n```');
    const all = capture(root)!;
    expect(all.markdown).toContain("````ts");
    expect(all.markdown).toContain('const b = "😀";');
    expect(all.markdown).not.toMatch(/Копировать|TypeScript|Скопировано/);
    const code = leaf(root, "pre code");
    const part = capture(root, code, 6, code, 7)!;
    expect(part.markdown).toBe("```ts\na\n```");
  });
  it("excludes code-copy failure feedback from a selection across the whole code block", async () => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: vi.fn() }, configurable: true });
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValueOnce(new Error("clipboard denied"));
    const root = fixture("```js\nconst safe = true;\n```");
    fireEvent.click(screen.getByRole("button", { name: "Копировать код" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Не удалось скопировать");
    const saved = capture(root)!;
    expect(saved.markdown).toBe("```js\nconst safe = true;\n```");
  });
  it("handles inline backticks and thematic breaks", () => {
    const root = fixture("some ``a`b``\n\n---\n\nend");
    const saved = capture(root)!;
    expect(saved.markdown).toContain("``a`b``");
    expect((chatNoteMarkdown.parse(saved.markdown) as Root).children.some((n) => n.type === "thematicBreak")).toBe(
      true,
    );
  });
  it("creates a valid partial table with empty unselected header/cells", () => {
    const root = fixture(
      "| Secret header | Other header |\n| - | - |\n| PRIVATE | partial 😀 selected |\n| last | tail |",
    );
    const text = leaf(root, "tbody tr td:nth-child(2) p span:nth-child(3)");
    const saved = capture(root, text, 0, text, 8)!;
    expect(saved.markdown).toContain("selected");
    expect(saved.markdown).not.toMatch(/PRIVATE|Secret|Other|partial|last|tail|😀/);
    const tree = chatNoteMarkdown.parse(saved.markdown) as Root;
    expect(tree.children[0].type).toBe("table");
    if (tree.children[0].type === "table") {
      expect(tree.children[0].children).toHaveLength(2);
      expect(tree.children[0].children[1].children[0].children).toHaveLength(0);
    }
  });
  it("clips across multiple table cells and adjacent blocks", () => {
    const root = fixture("before\n\n| A | B |\n| - | - |\n| one | two |\n| three | four |\n\nafter");
    const start = leaf(root, "tbody tr:first-child td:first-child span"),
      end = root.lastElementChild!.querySelector("span")!.firstChild!;
    const saved = capture(root, start, 1, end, 3)!;
    expect(saved.markdown).toContain("ne");
    expect(saved.markdown).not.toMatch(/before|one|after/);
    expect(saved.markdown).toContain("aft");
  });
  it("excludes citation labels, private hrefs, hidden renderer nodes and controls", () => {
    const root = document.createElement("div");
    root.innerHTML =
      '<p>text <a href="/api/regular-notes/private">private label</a> <a href="https://example.org/spaces/x/notes/id">note label</a><span data-chat-return-id="citation">SOURCE SECRET</span><span hidden>HIDDEN</span><button>COPY</button><span aria-hidden="true">SERVICE</span></p>';
    document.body.append(root);
    const saved = capture(root)!;
    root.remove();
    expect(saved.markdown).toContain("private label");
    expect(saved.markdown).toContain("note label");
    expect(saved.markdown).not.toMatch(/api|https|SOURCE|HIDDEN|COPY|SERVICE/);
  });
  it("ignores collapsed, multi-answer and question-crossing selections", () => {
    const root = fixture("answer");
    const other = document.createElement("p");
    other.textContent = "other message";
    document.body.append(other);
    expect(capture(root, root, 0, root, 0)).toBeNull();
    capture(root, root, 0, other, 1);
    expect(readChatNoteSelection(document.body)).toBeNull();
    other.remove();
  });
  it("uses a readable fallback of exactly clipped text if structural serialization fails", () => {
    const root = fixture("First block\n\n**Second block**\n\nThird unselected block");
    const first = leaf(root, "p:first-child span"),
      last = leaf(root, "strong span:nth-child(2)");
    const stringify = vi.spyOn(chatNoteMarkdown, "stringify").mockImplementationOnce(() => {
      throw new Error("unsupported structure");
    });
    const saved = capture(root, first, 2, last, 5)!;
    stringify.mockRestore();
    expect(saved.text).toContain("rst block\nSecond block");
    expect(saved.markdown).toContain("rst block");
    expect(saved.markdown).toContain("Second block");
    expect(saved.markdown).not.toContain("Third");
  });
});
it("cleans source AST without destroying literal code or resolving live sources", () => {
  const text =
    "[normal][ref]\n\n[ref]: https://example.org\n\n[source](#citation-c1) [private](https://app.test/spaces/123/notes/uuid)\n\n`[literal](#citation-c1)`\n\n```md\n[inside](#citation-c1)\n```";
  const saved = prepareChatNoteMarkdown(text);
  expect(saved).toContain("[normal](https://example.org)");
  expect(saved).toContain("private");
  expect(saved).not.toContain("https://app.test");
  expect(saved).not.toContain("[source]");
  expect(saved).toContain("`[literal](#citation-c1)`");
  expect(saved).toContain("[inside](#citation-c1)");
});
it.each([
  "/notes/id",
  "https://app.test/api/images/123",
  "https://app.test/%61pi/notes/1",
  "javascript:alert(1)",
  "data:text/plain,hi",
  "https://user:secret@example.org/x",
])("does not carry private/unsafe URL %s", (url) => expect(publicChatNoteLink(url)).toBe(false));
it("retains ordinary public editorial links", () =>
  expect(publicChatNoteLink("https://example.org/notes/markdown-writing")).toBe(true));
it("does not export a private autolink as raw visible URL", () => {
  expect(prepareChatNoteMarkdown("Before https://app.test/api/regular-notes/private after")).toBe("Before  after");
});
