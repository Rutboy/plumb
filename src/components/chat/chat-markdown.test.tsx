import { prepareChatNoteMarkdown } from "@/lib/ai/chat/note-markdown";
import type { ChatRun } from "@/lib/client/ai-chat";
import { citations, answerComponents } from "./chat-sources";
import { setLanguage } from "@/i18n";
setLanguage("ru");
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ChatMarkdown } from "./chat-markdown";

afterEach(cleanup);
it("renders GFM, bounded table/code containers and no executable model HTML", () => {
  const { container } = render(
    <ChatMarkdown
      text={
        '# Заголовок\n\n**Жирный** и ~~старый~~\n\n| А | Б |\n| - | - |\n| 1 | 2 |\n\n```js\nalert("safe text")\n```\n\n<script>alert(1)</script>\n\n[ссылка](javascript:alert%281%29)\n\n![картинка](https://tracker.invalid/pixel)'
      }
    />,
  );
  expect(screen.getByRole("heading", { name: "Заголовок" })).toBeInTheDocument();
  expect(screen.getByRole("region", { name: "Таблица" })).toContainElement(screen.getByRole("table"));
  expect(screen.getByRole("button", { name: "Копировать код" })).toBeInTheDocument();
  expect(container.querySelector("script")).toBeNull();
  expect(container.querySelector("img")).toBeNull();
  expect(container.querySelector('a[href^="javascript:"]')).toBeNull();
});

it("uses read-only editor list presentation and retains emitted words during streaming", () => {
  const { container, rerender } = render(<ChatMarkdown text="Раз **два**" streaming />);
  const first = container.querySelector(".kakdela-readonly-word");
  rerender(<ChatMarkdown text="Раз **два** три четыре" streaming />);
  expect(container.querySelector(".kakdela-readonly-word")).toBe(first);
  expect(container).toHaveTextContent("Раз два три четыре");
  rerender(<ChatMarkdown text={"3. Шаг\n4. Следующий\n\n- Родитель\n  - Ребёнок\n\n- [x] Готово\n- [ ] Дальше"} />);
  expect(container.querySelector("ol")).toHaveAttribute("start", "3");
  expect(container.querySelector(".label.ordered")).toHaveTextContent("3.");
  expect(container.querySelector("ul ul .label.bullet svg")).not.toBeNull();
  expect(screen.getByRole("checkbox", { name: "Завершённая задача" })).toHaveAttribute("aria-checked", "true");
  expect(screen.getByRole("checkbox", { name: "Незавершённая задача" })).toHaveAttribute("aria-disabled", "true");
  expect(container.querySelector("[contenteditable]")).toBeNull();
});

it("does not replay an existing word when closing Markdown remounts it or streaming resumes", () => {
  const { container, rerender } = render(<ChatMarkdown text="Слово **важный" streaming />);
  rerender(<ChatMarkdown text="Слово **важный** шаг." streaming />);
  expect(container.querySelector("strong .kakdela-readonly-word")).not.toHaveAttribute("data-reveal");
  expect(
    Array.from(container.querySelectorAll("[data-reveal]")).some((word) => word.textContent?.trim() === "шаг."),
  ).toBe(true);
  rerender(<ChatMarkdown text="Слово **важный** шаг." />);
  expect(container.querySelector("[data-reveal]")).toBeNull();
  rerender(<ChatMarkdown text="Слово **важный** шаг." streaming />);
  expect(container.querySelector("[data-reveal]")).toBeNull();
  rerender(<ChatMarkdown text="Слово **важный** шаг. Дальше" streaming />);
  expect(Array.from(container.querySelectorAll("[data-reveal]")).map((word) => word.textContent)).toEqual(["Дальше"]);
});

it("keeps decoded Markdown visible when its source positions cannot identify new words precisely", () => {
  const { container, rerender } = render(<ChatMarkdown text={"Старое &amp;"} />);
  rerender(<ChatMarkdown text={"Старое &amp; новое"} streaming />);
  expect(container).toHaveTextContent("Старое & новое");
  expect(container.querySelector("[data-reveal]")).toBeNull();
});

it("shows replacement text immediately instead of inheriting the previous word's reveal", () => {
  const { container, rerender } = render(<ChatMarkdown text="Старое" streaming />);
  expect(container.querySelector("[data-reveal]")).not.toBeNull();
  rerender(<ChatMarkdown text="Замена" streaming />);
  expect(container).toHaveTextContent("Замена");
  expect(container.querySelector("[data-reveal]")).toBeNull();
});

it("permits confirmed web citations only in the reply and exported note", () => {
  const sources = [
    {
      kind: "web-page" as const,
      id: "c1",
      inline: true,
      url: "https://example.org/",
      title: "Example",
      accessedAt: "2026-01-01T00:00:00.000Z",
    },
  ];
  const text =
    "[valid](#citation-c1) [forged](#citation-c2) [unverified](https://other.org/) [local](http://127.0.0.1/) ![img](file:///x)";
  const { container } = render(<ChatMarkdown text={text} components={answerComponents(sources, true)} />);
  expect([...container.querySelectorAll("a")].map((a) => a.href)).toEqual(["https://example.org/"]);
  expect(container.querySelector("img")).toBeNull();
  const note = prepareChatNoteMarkdown(text, sources, true, true);
  expect(note).toContain("https://example.org/");
  expect(note).not.toMatch(/other\.org|127\.0\.0\.1|file:|#citation/);
});
it("retains the original citation ordinal, ignores code and unused evidence and exports local labels only", () => {
  const source = { url: "https://example.org/", title: "Unused", accessedAt: "2026-03-20T00:00:00.000Z" };
  const row = {
    run: "run",
    answer: "`[sample](#citation-c1)` [minutes][m]\n\n[m]: #citation-c2",
    sources: [source, { kind: "journal", title: "2026-03-20", spaceId: "private", id: "private-note" }],
  } as ChatRun;
  const used = citations(row);
  expect(used).toHaveLength(1);
  expect(used[0]).toMatchObject({ kind: "journal", index: 1, id: "c2" });
  const exported = prepareChatNoteMarkdown("[minutes](#citation-c2)", used, true, true);
  expect(exported).toContain("2026-03-20");
  expect(exported).not.toMatch(/Unused|private|citation/);
});

it("exports verified document and recording labels without paths, keys or generated files", () => {
  const row = {
    run: "local-run",
    answer: "Report [source](#citation-c1) [source](#citation-c2)",
    sources: [
      { kind: "document", id: "private-one", title: "Sales.xlsx · XLSX Sales R2C3–R2C4", spaceId: null },
      { kind: "document", id: "private-two", title: "Meeting.wav · WAV · STT", spaceId: null },
    ],
  } as ChatRun;
  const used = citations(row);
  const text = prepareChatNoteMarkdown(row.answer, used, true, true);
  expect(text).toContain("Sales.xlsx · XLSX Sales R2C3–R2C4");
  expect(text).toContain("Meeting.wav · WAV · STT");
  expect(text).not.toMatch(/private-|local-run|#citation-|file:|asset:|transcript/);
  render(<ChatMarkdown text={row.answer} components={answerComponents(used, true)} />);
  expect(screen.getByRole("button", { name: /Sales.xlsx/ })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Meeting.wav/ })).toBeInTheDocument();
});
