import { setLanguage } from "@/i18n";
import { configureReliableImageClipboardSchema } from "@/lib/editor/milkdown-reliability";
import { editorViewCtx } from "@milkdown/kit/core";
import { closeHistory, redo, undo } from "@milkdown/kit/prose/history";
import { TextSelection } from "@milkdown/kit/prose/state";
import { beforeEach, afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkStringify from "remark-stringify";
import type { Root } from "mdast";
import { KakDelaEditorBuilder } from "../core";
import { getBlockTarget } from "../commands/block-target";
import { duplicateBlock } from "../commands/duplicate-block";
import { moveBlock } from "../commands/move-block";
import { createConnectionsPlugin, editorConnectionBindings, refreshConnectionBindings } from "./plugin";
import { remarkWikiLinks } from "./remark-wiki-links";
import { findConnectionQuery } from "./query";
import { remarkSymbols } from "./remark-symbols";
import { findWikiLinks } from "@/lib/wiki-links";
import { findMentions } from "@/lib/mentions";
import type { EditorView } from "@milkdown/kit/prose/view";
import type { EditorConnectionBinding, EditorConnectionsOptions } from "./types";

// Preserve the language of the original KakDela UI assertions.
beforeEach(() => setLanguage("ru"));
afterEach(() => setLanguage("en"));

const editors: KakDelaEditorBuilder[] = [];
const roots: HTMLElement[] = [];
const fixtureTimeouts = vi.spyOn(globalThis, "setTimeout");
afterAll(() => fixtureTimeouts.mockRestore());
afterEach(async () => {
  await Promise.all(editors.splice(0).map((editor) => editor.destroy()));
  // Milkdown retains resolved initialization timeouts. Cancel this fixture's
  // callbacks after editor teardown, before the jsdom globals are removed.
  for (const timeout of fixtureTimeouts.mock.results) {
    if (timeout.type === "return") clearTimeout(timeout.value);
  }
  fixtureTimeouts.mockClear();
  roots.splice(0).forEach((root) => root.remove());
});
async function createEditor(markdown: string, options?: EditorConnectionsOptions) {
  const root = document.createElement("div");
  document.body.append(root);
  roots.push(root);
  const editor = new KakDelaEditorBuilder({ root, defaultValue: markdown });
  editor.editor.config(configureReliableImageClipboardSchema);
  if (options) editor.editor.use(createConnectionsPlugin(options));
  editors.push(editor);
  await editor.create();
  const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
  view.setProps({ handleScrollToSelection: () => true });
  return { editor, view, root };
}
const options = (bindings: EditorConnectionBinding[] = []): EditorConnectionsOptions => ({
  search: vi.fn(async () => []),
  onActivate: vi.fn(),
  getBindings: () => bindings,
  onBindingsChange: vi.fn(),
});

function typeText(view: EditorView, text: string) {
  for (const character of text) {
    const { from, to } = view.state.selection;
    const handled = view.someProp("handleTextInput", (handler) =>
      handler(view, from, to, character, () => view.state.tr.insertText(character, from, to)),
    );
    if (!handled) view.dispatch(view.state.tr.insertText(character, from, to));
  }
}

describe("literal connection input", () => {
  it("keeps a text mention after a leading inline wiki link portable on reopen", async () => {
    const { editor, view } = await createEditor("[[Work/Plan|Alias]]", options());
    view.dispatch(view.state.tr.insertText(" @User_123", view.state.doc.content.size - 1));
    expect(editor.getMarkdown().trim()).toBe("[[Work/Plan|Alias]] @User_123");
    const reopened = await createEditor(editor.getMarkdown(), options());
    expect(reopened.root.querySelector("[data-kakdela-mention]")?.textContent).toBe("@User_123");
  });
  it.each([
    "#product_management_road_map",
    "#план_развития_проекта",
    "#проект/новый_этап_работы",
    "@Иван_Иванов_проект",
    "@project_manager_team",
    "#__tag__",
    "@__member__",
  ])("types and reopens %s without consuming underscores", async (text) => {
    const { editor, view, root } = await createEditor("", options());
    typeText(view, text);
    expect(view.state.doc.textContent).toBe(text);
    expect(root.querySelector("em, strong")).toBeNull();
    const selector = text.startsWith("#") ? "[data-kakdela-tag]" : "[data-kakdela-mention]";
    expect(root.querySelectorAll(selector)).toHaveLength(1);
    expect(root.querySelector(selector)?.textContent).toBe(text);
    const reopened = await createEditor(editor.getMarkdown(), options());
    expect(reopened.view.state.doc.textContent).toBe(text);
    expect(reopened.root.querySelector(selector)?.textContent).toBe(text);
  });

  it.each(["**#product_management**", "**@Иван_Иванов**", "*#project/road_map*", "*текст* #my_tag"])(
    "preserves outer formatting when typing %s",
    async (text) => {
      const { editor, view, root } = await createEditor("", options());
      typeText(view, text);
      expect(root.querySelector(text.startsWith("**") ? "strong" : "em")).not.toBeNull();
      const saved = editor.getMarkdown();
      const reopened = await createEditor(saved, options());
      expect(reopened.view.state.doc.toJSON()).toEqual(view.state.doc.toJSON());
    },
  );

  it.each(["#project/road_map", "@project_manager"])(
    "edits and deletes underscores in the middle of %s with Undo/Redo",
    async (token) => {
      const source = `До ${token} после`;
      const { editor, view, root } = await createEditor(source, options());
      const selector = token.startsWith("#") ? "[data-kakdela-tag]" : "[data-kakdela-mention]";
      // Edit an existing internal separator and both ends of the value.
      for (const offset of [token.indexOf("_"), 1, token.length]) {
        const position = 1 + "До ".length + offset;
        view.dispatch(closeHistory(view.state.tr).setSelection(TextSelection.create(view.state.doc, position)));
        typeText(view, "_");
        const changed = token.slice(0, offset) + "_" + token.slice(offset);
        expect(root.querySelector(selector)?.textContent).toBe(changed);
        expect(root.querySelector("em, strong")).toBeNull();
        expect(undo(view.state, view.dispatch)).toBe(true);
        expect(view.state.doc.textContent).toBe(source);
        expect(redo(view.state, view.dispatch)).toBe(true);
        expect(root.querySelector(selector)?.textContent).toBe(changed);
        view.dispatch(closeHistory(view.state.tr).delete(position, position + 1));
        expect(root.querySelector(selector)?.textContent).toBe(token);
      }
      const separator = 1 + "До ".length + token.indexOf("_");
      view.dispatch(view.state.tr.delete(separator, separator + 1));
      expect(root.querySelector(selector)?.textContent).toBe(token.replace("_", ""));
      const reopened = await createEditor(editor.getMarkdown(), options());
      expect(reopened.view.state.doc.textContent).toBe(source.replace("_", ""));
    },
  );

  it("keeps Markdown clipboard input, external marks and escaped literals portable", async () => {
    const { editor, view, root } = await createEditor("", options());
    const text = "#product_management_road_map #проект/новый_этап @Иван_Иванов **@project_manager**";
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: { getData: (kind: string) => (kind === "text/plain" ? text : "") },
    });
    view.dom.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(root.querySelectorAll("[data-kakdela-tag]")).toHaveLength(2);
    expect(root.querySelectorAll("[data-kakdela-mention]")).toHaveLength(2);
    expect(root.querySelector("strong")?.textContent).toBe("@project_manager");
    const reopened = await createEditor(editor.getMarkdown(), options());
    expect(reopened.view.state.doc.toJSON()).toEqual(view.state.doc.toJSON());
  });

  it("does not format literal underscores after a native composition commit", async () => {
    const { view, root } = await createEditor("#план_развития @Иван_Иванов", options());
    view.dispatch(view.state.tr.insertText("_", view.state.doc.content.size - 1));
    view.dom.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "_" }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(view.state.doc.textContent).toBe("#план_развития @Иван_Иванов_");
    expect(root.querySelector("em, strong")).toBeNull();
    expect(root.querySelector("[data-kakdela-mention]")?.textContent).toBe("@Иван_Иванов_");
  });

  it.each(["#tag_", "@member_"])("keeps recognition when deleting a trailing underscore in %s", async (token) => {
    const { view, root } = await createEditor(token, options());
    view.dispatch(view.state.tr.delete(token.length, token.length + 1));
    expect(root.querySelector("[data-kakdela-tag], [data-kakdela-mention]")?.textContent).toBe(token.slice(0, -1));
  });

  it("does not promote an escaped mention when deleting adjacent text", async () => {
    const { editor, view, root } = await createEditor(String.raw`\@literal_name `, options());
    view.dispatch(view.state.tr.insertText(" ", view.state.doc.content.size - 1));
    const end = view.state.doc.content.size - 1;
    view.dispatch(view.state.tr.delete(end - 1, end));
    expect(root.querySelector("[data-kakdela-mention]")).toBeNull();
    expect(findMentions(editor.getMarkdown())).toEqual([]);
    const reopened = await createEditor(editor.getMarkdown(), options());
    expect(reopened.view.state.doc.textContent).toBe("@literal_name");
    expect(reopened.root.querySelector("[data-kakdela-mention]")).toBeNull();
  });

  it.each(["*обычный текст*", "_обычный текст_", "**обычный_текст**", "__обычный текст__", "`обычный_текст`"])(
    "still formats ordinary Markdown: %s",
    async (text) => {
      const { view, root } = await createEditor("", options());
      typeText(view, text);
      expect(view.state.doc.textContent).toBe(text.replace(/^([*_`]{1,2})(.*?)\1$/u, "$2"));
      expect(root.querySelector("em, strong, code")).not.toBeNull();
    },
  );

  it.each(["#my_tag _обычный текст_", "@project_manager _обычный текст_"])(
    "formats underscores outside a preceding symbol: %s",
    async (text) => {
      const { view, root } = await createEditor("", options());
      typeText(view, text);
      expect(root.querySelector("em")?.textContent).toBe("обычный текст");
      expect(view.state.doc.textContent).toBe(text.replace("_обычный текст_", "обычный текст"));
    },
  );
});

describe("portable wiki Markdown", () => {
  it.each([
    ["[[План продукта]]", "продукта"],
    ["#работа/проект", "проект"],
    ["@Иван_Иванов", "Иванов"],
  ])(
    "preserves every authored character when a partial semantic span is formatted: %s",
    async (source, selectedText) => {
      const { editor, view } = await createEditor(source, options());
      let from = -1;
      view.state.doc.descendants((node, position) => {
        if (node.isText && node.text?.includes(selectedText)) from = position + node.text.indexOf(selectedText);
      });
      expect(from).toBeGreaterThan(0);
      view.dispatch(view.state.tr.addMark(from, from + selectedText.length, view.state.schema.marks.strong!.create()));
      expect(view.state.doc.textContent).toBe(source);
      const saved = editor.getMarkdown();
      expect(saved).toContain(source);
      const reopened = await createEditor(saved, options());
      expect(reopened.view.state.doc.textContent).toBe(source);
    },
  );

  it("keeps wiki aliases portable inside a GFM table cell", async () => {
    const { editor, view } = await createEditor("| Колонка |\n| --- |\n| Текст |\n", options());
    let from = -1;
    view.state.doc.descendants((node, position) => {
      if (node.isText && node.text === "Текст") from = position;
    });
    expect(from).toBeGreaterThan(0);
    view.dispatch(view.state.tr.insertText("[[План|Подпись]]", from, from + "Текст".length));
    const saved = editor.getMarkdown();
    expect(saved).toContain(String.raw`[[План\|Подпись]]`);
    const link = findWikiLinks(saved)[0];
    expect(link).toMatchObject({ target: "План", alias: "Подпись" });
    const reopened = await createEditor(saved, options());
    expect(reopened.root.querySelector("[data-kakdela-wiki]")?.getAttribute("data-kakdela-wiki")).toBe("План");
    expect(reopened.view.state.doc.textContent).toContain("[[План|Подпись]]");
  });

  it.each([
    [String.raw`[[A\|B|Alias]]`, "A|B", "Alias"],
    [String.raw`[[A\[B\]|Alias]]`, "A[B]", "Alias"],
    [String.raw`[[A\]|Alias \[label\]]]`, "A]", "Alias [label]"],
    [String.raw`[[A\]]]`, "A]", null],
    [String.raw`[[A\\|Alias]]`, "A\\", "Alias"],
  ])("keeps escaped targets and aliases inside GFM tables: %s", async (raw, target, alias) => {
    const { editor, view } = await createEditor("| Колонка |\n| --- |\n| Текст |\n", options());
    let from = -1;
    view.state.doc.descendants((node, position) => {
      if (node.isText && node.text === "Текст") from = position;
    });
    view.dispatch(view.state.tr.insertText(raw, from, from + "Текст".length));
    const saved = editor.getMarkdown();
    expect(findWikiLinks(saved)[0]).toMatchObject({ target, alias });
    const reopened = await createEditor(saved, options());
    expect(reopened.root.querySelector("[data-kakdela-wiki]")?.getAttribute("data-kakdela-wiki")).toBe(target);
    expect(reopened.view.state.doc.textContent).toContain(raw);
  });

  it("keeps image-alt examples outside semantic occurrence ordinals", async () => {
    const source = "![alt @hidden [[Hidden]]](https://example.test/photo.png) @visible [[Visible]]";
    const config = options([
      { kind: "WIKI", ordinal: 0, targetId: "visible-note" },
      { kind: "MEMBER", ordinal: 0, targetId: "visible-member" },
    ]);
    const { editor, view, root } = await createEditor(source, config);
    refreshConnectionBindings(editor.editor, config);
    expect(
      [...root.querySelectorAll("[data-kakdela-wiki]")].map((node) => node.getAttribute("data-kakdela-wiki")),
    ).toEqual(["Visible"]);
    expect(
      [...root.querySelectorAll("[data-kakdela-mention]")].map((node) => node.getAttribute("data-kakdela-mention")),
    ).toEqual(["visible"]);
    let alt = "";
    view.state.doc.descendants((node) => {
      if (node.type.name === "image") alt = node.attrs.alt as string;
    });
    expect(alt).toBe("alt @hidden [[Hidden]]");
    expect(findWikiLinks(source).map((item) => item.target)).toEqual(["Visible"]);
    expect(findMentions(source).map((item) => item.value)).toEqual(["visible"]);
    expect(editorConnectionBindings(view.state)).toEqual(config.getBindings!());
    const reopened = await createEditor(editor.getMarkdown(), config);
    let restoredAlt = "";
    reopened.view.state.doc.descendants((node) => {
      if (node.type.name === "image") restoredAlt = node.attrs.alt as string;
    });
    expect(restoredAlt).toBe(alt);
  });

  it.each([
    "Обсудили [[План развития продукта]] и [[English 中文 😀]].",
    "[[Папка/Заметка|Пользовательская подпись]]",
    "[[2026-10-10|Сегодня]]",
    String.raw`[[A\|B|Подпись \[пример\]]]`,
    "**[[Жирная ссылка]]** и *[[Курсивная ссылка]]*",
    "- [ ] Обсудить [[План]]\n  - Вложенный [[Контекст]]",
  ])("keeps literal syntax after edit and reload: %s", async (source) => {
    const { editor, view } = await createEditor(source, options());
    const markdown = editor.getMarkdown();
    expect(markdown).toContain(source.split("\n")[0]!.replace("- [ ]", "* [ ]"));
    view.dispatch(view.state.tr.insertText(" хвост", view.state.doc.content.size - 1));
    const saved = editor.getMarkdown();
    const reopened = await createEditor(saved, options());
    expect(reopened.editor.getMarkdown()).toBe(saved);
    expect(saved).not.toContain("targetId");
  });

  it("keeps escaped syntax and code literal through unrelated edits", async () => {
    const { editor, view, root } = await createEditor(
      String.raw`\[[Пример]] и \[\[Другой]] и ` + "`[[Код]]`\n\n```md\n[[Блок]]\n```\n\nХвост",
      options(),
    );
    expect(root.querySelector("[data-kakdela-wiki]")).toBeNull();
    view.dispatch(view.state.tr.insertText("!", view.state.doc.content.size - 1));
    const saved = editor.getMarkdown();
    expect(saved).toContain(String.raw`\[\[Пример]]`);
    const reopened = await createEditor(saved, options());
    expect(reopened.root.querySelector("[data-kakdela-wiki]")).toBeNull();
    expect(reopened.editor.getMarkdown()).toBe(saved);
  });

  it("preserves escaped syntax and existing identities through move, Undo and Redo", async () => {
    const literal = String.raw`\[\[Example]] \@person \#topic`;
    const binding = { kind: "WIKI", ordinal: 0, targetId: "12345678-0000-4000-8000-000000000001" } as const;
    const { editor, view, root } = await createEditor(`Before\n\n${literal} [[Real]]\n\nAfter`, options([binding]));
    await Promise.resolve();
    const before = editor.getMarkdown();
    const target = getBlockTarget(view.state, { handle: view.state.doc.child(0).nodeSize })!;
    expect(moveBlock(view.state, target, "up", view.dispatch, view)).toBe(true);
    const moved = editor.getMarkdown();
    expect(moved).toBe(before.replace("Before\n\n", "").replace("\n\nAfter", "\n\nBefore\n\nAfter"));
    expect(root.querySelectorAll("[data-kakdela-wiki]")).toHaveLength(1);
    expect(editorConnectionBindings(view.state)).toEqual([binding]);
    expect(undo(view.state, view.dispatch)).toBe(true);
    expect(editor.getMarkdown()).toBe(before);
    expect(redo(view.state, view.dispatch)).toBe(true);
    expect(editor.getMarkdown()).toBe(moved);
    expect(editorConnectionBindings(view.state)).toEqual([binding]);
  });

  it("preserves literal tokens and resolved links when duplicating a block through Undo and Redo", async () => {
    const literal = String.raw`\[\[Example]] \@person`;
    const binding = { kind: "WIKI", ordinal: 0, targetId: "12345678-0000-4000-8000-000000000001" } as const;
    const { editor, view, root } = await createEditor(`${literal} [[Real]]\n\nAfter`, options([binding]));
    await Promise.resolve();
    const before = editor.getMarkdown();
    const target = getBlockTarget(view.state, { handle: 0 })!;
    expect(duplicateBlock(view, target, view.dispatch)).toBe(true);
    const copied = editor.getMarkdown();
    expect(copied).toBe(`${literal} [[Real]]\n\n${before}`);
    const linked = () => editorConnectionBindings(view.state);
    expect(linked()).toEqual([binding, { ...binding, ordinal: 1 }]);
    expect(undo(view.state, view.dispatch)).toBe(true);
    expect(editor.getMarkdown()).toBe(before);
    expect(redo(view.state, view.dispatch)).toBe(true);
    expect(editor.getMarkdown()).toBe(copied);
    expect(root.querySelectorAll("[data-kakdela-wiki]")).toHaveLength(2);
    expect(root.querySelector("[data-kakdela-mention]")).toBeNull();
    expect(linked()).toEqual([binding, { ...binding, ordinal: 1 }]);
  });

  it("uses the same safe AST for read-only aliases and dates", async () => {
    const processor = unified().use(remarkParse).use(remarkWikiLinks).use(remarkStringify);
    const tree = (await processor.run(
      processor.parse("[[План|Подпись]] и [[2026-10-10]] и `[[Код]]` и \\[[Пример]]"),
    )) as Root;
    const paragraph = tree.children[0];
    if (paragraph?.type !== "paragraph") throw new Error("Expected paragraph");
    const links = paragraph.children.filter((node) => node.type === "wikiLink");
    expect(links).toHaveLength(2);
    expect(links[0]?.children[0]?.value).toBe("Подпись");
    expect(links[0]?.data).toMatchObject({ hProperties: { "data-wiki-target": "План", "data-wiki-ordinal": 0 } });
    expect(links[1]?.data).toMatchObject({ hProperties: { href: "/day/2026-10-10", "data-wiki-ordinal": 1 } });
    expect(processor.stringify(tree)).toContain("[[План|Подпись]]");
  });

  it("renders hierarchical tags and portable mentions without interpreting email, escapes or code", async () => {
    const processor = unified().use(remarkParse).use(remarkWikiLinks).use(remarkSymbols).use(remarkStringify);
    const markdown = "#проект/этап @Иван_Иванов mail@example.com `#код @код` " + String.raw`\@пример`;
    const tree = (await processor.run(processor.parse(markdown))) as Root;
    const paragraph = tree.children[0];
    if (paragraph?.type !== "paragraph") throw new Error("Expected paragraph");
    const symbols = paragraph.children.filter((node) => node.type === "connectionSymbol");
    expect(symbols.map((node) => [node.kind, node.value])).toEqual([
      ["tag", "#проект/этап"],
      ["mention", "@Иван_Иванов"],
    ]);
    expect(symbols[1]?.data).toMatchObject({
      hProperties: { "data-kakdela-mention": "Иван_Иванов", "data-mention-ordinal": 0 },
    });
    const { editor, view } = await createEditor(markdown, options());
    view.dispatch(view.state.tr.insertText(" хвост", view.state.doc.content.size - 1));
    const saved = editor.getMarkdown();
    expect(saved).toContain("#проект/этап @Иван_Иванов");
    expect(saved).toContain("mail@example.com");
    expect(saved).toContain(String.raw`\@пример`);
    const reopened = await createEditor(saved, options());
    expect(reopened.root.querySelectorAll("[data-kakdela-mention]")).toHaveLength(1);
    expect(reopened.root.querySelector('[data-kakdela-mention="пример"]')).toBeNull();
  });

  it.each([
    ["@Алексей. Затем @Иван", ["Алексей", "Иван"], []],
    ["@scope/pkg @domain.com @Алексей", ["Алексей"], []],
    [
      String.raw`#product\_management \#старый/тег #parent/child/ @Иван\_Иванов`,
      ["Иван_Иванов"],
      ["product_management", "старый/тег", "parent/child"],
    ],
    ["𐐀#слово 𐐀@слово 😀#метка 😀@упоминание", ["упоминание"], ["метка"]],
  ])("matches symbol boundaries with the domain parser: %s", async (source, mentions, tags) => {
    const config = options();
    const { editor, root } = await createEditor(source, config);
    expect(
      [...root.querySelectorAll("[data-kakdela-mention]")].map((element) =>
        element.getAttribute("data-kakdela-mention"),
      ),
    ).toEqual(mentions);
    expect(
      [...root.querySelectorAll("[data-kakdela-tag]")].map((element) => element.getAttribute("data-kakdela-tag")),
    ).toEqual(tags);
    const saved = editor.getMarkdown();
    const reopened = await createEditor(saved, config);
    expect(
      [...reopened.root.querySelectorAll("[data-kakdela-mention]")].map((element) =>
        element.getAttribute("data-kakdela-mention"),
      ),
    ).toEqual(mentions);
    expect(
      [...reopened.root.querySelectorAll("[data-kakdela-tag]")].map((element) =>
        element.getAttribute("data-kakdela-tag"),
      ),
    ).toEqual(tags);
  });
});

describe("editor connection identity", () => {
  it("maps duplicate title bindings through an insertion and Undo/Redo", async () => {
    const supplied: EditorConnectionBinding[] = [
      { kind: "WIKI", ordinal: 0, targetId: "first" },
      { kind: "WIKI", ordinal: 1, targetId: "second" },
    ];
    const { editor, view } = await createEditor("[[План]] и [[План]]", options(supplied));
    refreshConnectionBindings(editor.editor, options(supplied));
    expect(editorConnectionBindings(view.state)).toEqual(supplied);
    view.dispatch(view.state.tr.insertText("[[Новый]] ", 1));
    expect(editorConnectionBindings(view.state)).toEqual([
      { ...supplied[0]!, ordinal: 1 },
      { ...supplied[1]!, ordinal: 2 },
    ]);
    undo(view.state, view.dispatch);
    expect(editorConnectionBindings(view.state)).toEqual(supplied);
    redo(view.state, view.dispatch);
    expect(editorConnectionBindings(view.state)).toEqual([
      { ...supplied[0]!, ordinal: 1 },
      { ...supplied[1]!, ordinal: 2 },
    ]);
  });

  it("preserves identity when only alias changes and drops it when target changes", async () => {
    const config = options([{ kind: "WIKI", ordinal: 0, targetId: "target" }]);
    const { editor, view } = await createEditor("[[План|Подпись]]", config);
    refreshConnectionBindings(editor.editor, config);
    view.dispatch(view.state.tr.insertText("Новая", 8, 15));
    expect(editor.getMarkdown()).toBe("[[План|Новая]]\n");
    expect(editorConnectionBindings(view.state)).toEqual([{ kind: "WIKI", ordinal: 0, targetId: "target" }]);
    view.dispatch(view.state.tr.insertText("Другой", 3, 7));
    expect(editorConnectionBindings(view.state)).toEqual([]);
    expect(editor.getMarkdown()).toBe("[[Другой|Новая]]\n");
  });

  it("activates a completed link without reopening autocomplete on pointer focus", async () => {
    const config = options([{ kind: "WIKI", ordinal: 0, targetId: "target" }]);
    const { view, root } = await createEditor("[[План|Подпись]]", config);
    view.focus();
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 5)));
    expect(document.querySelector(".kakdela-connection-popup")).toBeNull();
    (root.querySelector("[data-kakdela-wiki]") as HTMLElement).click();
    expect(config.onActivate).toHaveBeenCalledWith({ kind: "wiki", target: "План", ordinal: 0, targetId: "target" });
  });

  it.each([false, true])("makes wiki, tag and member links keyboard accessible (readonly=%s)", async (readOnly) => {
    const config = options();
    const { editor, root } = await createEditor("[[План]] #проект/новый_этап @Иван_Иванов", config);
    editor.setReadonly(readOnly);
    const links = root.querySelectorAll<HTMLElement>('[role="link"][tabindex="0"]');
    expect(links).toHaveLength(3);
    for (const link of links) {
      link.focus();
      const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
      link.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    }
    expect(config.onActivate).toHaveBeenNthCalledWith(1, { kind: "wiki", target: "План", ordinal: 0 });
    expect(config.onActivate).toHaveBeenNthCalledWith(2, { kind: "tag", target: "проект/новый_этап", ordinal: 0 });
    expect(config.onActivate).toHaveBeenNthCalledWith(3, { kind: "mention", target: "Иван_Иванов", ordinal: 0 });
    expect(editor.getMarkdown()).toBe("[[План]] #проект/новый_этап @Иван_Иванов\n");
  });

  it("does not serialize hydrated member UUIDs and keeps unbound mentions in ordinal counting", async () => {
    const config = options([{ kind: "MEMBER", ordinal: 1, targetId: "member-id" }]);
    const { editor, view } = await createEditor("@текст и @Иван_Иванов", config);
    refreshConnectionBindings(editor.editor, config);
    expect(editorConnectionBindings(view.state)).toEqual([{ kind: "MEMBER", ordinal: 1, targetId: "member-id" }]);
    expect(editor.getMarkdown()).toContain("@Иван_Иванов");
    expect(editor.getMarkdown()).not.toContain("member-id");
  });

  it("does not count escaped member examples before a real member binding", async () => {
    const config = options([{ kind: "MEMBER", ordinal: 0, targetId: "member-id" }]);
    const { editor, view } = await createEditor(String.raw`\@пример и @Иван_Иванов`, config);
    refreshConnectionBindings(editor.editor, config);
    expect(editorConnectionBindings(view.state)).toEqual([{ kind: "MEMBER", ordinal: 0, targetId: "member-id" }]);
    const bound = view.state.doc.firstChild?.lastChild;
    expect(bound?.text).toBe("@Иван_Иванов");
    expect(bound?.marks.find((mark) => mark.type.name === "member_mention")?.attrs.targetId).toBe("member-id");
  });
});

describe("connection autocomplete", () => {
  it("coalesces a fast Wiki prefix and cancels pending work on Escape", async () => {
    const config = options();
    const { view } = await createEditor("", config);
    view.focus();
    typeText(view, "[[roadmap");
    expect(config.search).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(config.search).toHaveBeenCalledTimes(1));
    expect(config.search).toHaveBeenLastCalledWith("wiki", "roadmap", expect.any(AbortSignal));
    typeText(view, "more");
    view.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(config.search).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".kakdela-connection-popup")).toBeNull();
  });
  it.each([
    ["#product_management_", "tag", "product_management_", "product_management_team"],
    ["#project/road_map_", "tag", "project/road_map_", "project/road_map_team"],
    ["@project_manager_", "mention", "project_manager_", "project_manager_team"],
  ] as const)("keeps autocomplete and selected identity while typing %s", async (typed, kind, query, value) => {
    const config = options();
    config.search = vi.fn(async () => [{ value, label: value, ...(kind === "mention" ? { id: "member-id" } : {}) }]);
    const { editor, view, root } = await createEditor("", config);
    view.focus();
    typeText(view, typed);
    await vi.waitFor(() => expect(document.querySelector(".kakdela-connection-option")?.textContent).toBe(value));
    expect(config.search).toHaveBeenLastCalledWith(kind, query, expect.any(AbortSignal));
    view.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    expect(view.state.doc.textContent).toBe(`${typed[0]}${value}`);
    expect(root.querySelector("em, strong")).toBeNull();
    if (kind === "mention") {
      const bindings = [{ kind: "MEMBER" as const, ordinal: 0, targetId: "member-id" }];
      expect(editorConnectionBindings(view.state)).toEqual(bindings);
      // Edits elsewhere and marks around the entire mention retain identity.
      view.dispatch(
        view.state.tr.addMark(1, view.state.doc.content.size - 1, view.state.schema.marks.strong!.create()),
      );
      expect(editorConnectionBindings(view.state)).toEqual(bindings);
      const reopened = await createEditor(editor.getMarkdown(), options(bindings));
      refreshConnectionBindings(reopened.editor.editor, options(bindings));
      expect(editorConnectionBindings(reopened.view.state)).toEqual(bindings);
    }
  });

  it.each([
    ["[[план", "wiki", "план"],
    ["[[", "wiki", ""],
    ["Текст #проект/этап", "tag", "проект/этап"],
    ["(@Иван", "mention", "Иван"],
  ])("recognizes %s", (text, kind, query) => {
    expect(findConnectionQuery(text)).toMatchObject({ kind, query, to: text.length });
  });
  it.each([String.raw`\[[пример`, "[[Готово]]", "[[План|alias", "mail@domain", "a#tag", "![[embed"])(
    "ignores %s",
    (text) => {
      expect(findConnectionQuery(text)).toBeNull();
    },
  );

  it("selects metadata by keyboard without losing caret or undo identity", async () => {
    const config = options();
    config.search = vi.fn(async () => [{ value: "Работа/План", label: "План", context: "Работа", id: "note-id" }]);
    config.onSelect = vi.fn();
    const { editor, view } = await createEditor("", config);
    view.focus();
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)).insertText("[[пл"));
    await vi.waitFor(() => expect(document.querySelector(".kakdela-connection-option")?.textContent).toContain("План"));
    const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    view.dom.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(editor.getMarkdown()).toBe("[[Работа/План]]\n");
    expect(view.state.selection.from).toBe("[[Работа/План]]".length + 1);
    expect(editorConnectionBindings(view.state)).toEqual([{ kind: "WIKI", ordinal: 0, targetId: "note-id" }]);
    expect(config.onSelect).toHaveBeenCalledWith({ kind: "wiki", ordinal: 0, id: "note-id", value: "Работа/План" });
  });

  it("creates only after explicit choice, ignores stale responses, and supports Escape", async () => {
    const config = options();
    const { editor, view } = await createEditor("", config);
    view.focus();
    view.dispatch(view.state.tr.insertText("[[Новая", 1));
    await vi.waitFor(() =>
      expect(document.querySelector(".kakdela-connection-option")?.textContent).toBe("Создать «Новая»"),
    );
    expect(config.onActivate).not.toHaveBeenCalled();
    view.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(document.querySelector(".kakdela-connection-popup")).toBeNull();
    view.dispatch(view.state.tr.insertText(" идея"));
    await vi.waitFor(() =>
      expect(document.querySelector(".kakdela-connection-option")?.textContent).toBe("Создать «Новая идея»"),
    );
    (document.querySelector(".kakdela-connection-option") as HTMLButtonElement).click();
    expect(editor.getMarkdown()).toBe("[[Новая идея]]\n");
    expect(config.onActivate).toHaveBeenCalledWith({ kind: "wiki", target: "Новая идея", ordinal: 0 });
  });

  it("drops stale metadata responses and closes the popup when the editor is destroyed", async () => {
    const pending: Array<{ signal: AbortSignal; resolve: (value: Array<{ value: string; label: string }>) => void }> =
      [];
    const config = options();
    config.search = (_kind, _query, signal) => new Promise((resolve) => pending.push({ signal, resolve }));
    const { editor, view } = await createEditor("", config);
    view.focus();
    view.dispatch(view.state.tr.insertText("[[А", 1));
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    view.dispatch(view.state.tr.insertText("Б"));
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    expect(pending).toHaveLength(2);
    expect(pending[0]?.signal.aborted).toBe(true);
    pending[0]!.resolve([{ value: "Старый", label: "Старый" }]);
    pending[1]!.resolve([{ value: "Новый", label: "Новый" }]);
    await vi.waitFor(() => expect(document.querySelector(".kakdela-connection-option")?.textContent).toBe("Новый"));
    await editor.destroy();
    editors.splice(editors.indexOf(editor), 1);
    expect(document.querySelector(".kakdela-connection-popup")).toBeNull();
    expect(pending[1]?.signal.aborted).toBe(true);
  });

  it("commits an explicit touch release even when WebKit omits its compatibility click", async () => {
    const config = options();
    const { editor, view } = await createEditor("", config);
    view.focus();
    view.dispatch(view.state.tr.insertText("[[Идея", 1));
    await vi.waitFor(() => expect(document.querySelector(".kakdela-connection-option")).not.toBeNull());
    const option = document.querySelector(".kakdela-connection-option")!;
    for (const type of ["pointerdown", "pointerup"]) {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.assign(event, {
        pointerId: 1,
        pointerType: "touch",
        clientX: 10,
        clientY: 10,
        button: 0,
        isPrimary: true,
      });
      option.dispatchEvent(event);
    }
    expect(editor.getMarkdown()).toBe("[[Идея]]\n");
    expect(config.onActivate).toHaveBeenCalledOnce();
    expect(config.onActivate).toHaveBeenCalledWith({ kind: "wiki", target: "Идея", ordinal: 0 });
  });

  it("cancels a touch swipe even when release returns to the original row", async () => {
    const config = options();
    const { editor, view } = await createEditor("", config);
    view.focus();
    view.dispatch(view.state.tr.insertText("[[Идея", 1));
    await vi.waitFor(() => expect(document.querySelector(".kakdela-connection-option")).not.toBeNull());
    const option = document.querySelector(".kakdela-connection-option")!;
    for (const [type, y] of [
      ["pointerdown", 10],
      ["pointermove", 40],
      ["pointermove", 10],
      ["pointerup", 10],
    ] as const) {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.assign(event, { pointerId: 1, pointerType: "touch", clientX: 10, clientY: y, button: 0, isPrimary: true });
      option.dispatchEvent(event);
    }
    option.dispatchEvent(new MouseEvent("click", { detail: 1, bubbles: true, cancelable: true }));
    expect(editor.getMarkdown()).not.toContain("[[Идея]]");
    expect(config.onActivate).not.toHaveBeenCalled();
  });

  it("offers a local-calendar day without proposing a regular note named after a DateKey", async () => {
    const config = options();
    const { view, editor } = await createEditor("", config);
    view.focus();
    view.dispatch(view.state.tr.insertText("[[2026-10-10", 1));
    await vi.waitFor(() =>
      expect(document.querySelector(".kakdela-connection-option")?.textContent).toBe("Открыть день 2026-10-10"),
    );
    view.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    expect(editor.getMarkdown()).toBe("[[2026-10-10]]\n");
    expect(config.onActivate).toHaveBeenCalledWith({ kind: "wiki", target: "2026-10-10", ordinal: 0 });
  });
});
