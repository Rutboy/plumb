import { editorText } from "@/i18n";
import { $markSchema, $remark } from "@milkdown/kit/utils";
import { remarkStringifyOptionsCtx } from "@milkdown/kit/core";
import type { Ctx } from "@milkdown/kit/ctx";
import { dateKeySchema } from "@/lib/date";
import { remarkWikiLinks } from "./remark-wiki-links";
import { remarkSymbols } from "./remark-symbols";

export const remarkWikiLinksPlugin = $remark<"remarkWikiLinks", undefined>("remarkWikiLinks", () => remarkWikiLinks);
export const remarkSymbolsPlugin = $remark<"remarkSymbols", undefined>("remarkSymbols", () => remarkSymbols);

export const wikiLinkSchema = $markSchema("wiki_link", () => ({
  inclusive: false,
  attrs: { target: { default: "" }, targetId: { default: null }, unavailable: { default: false } },
  parseDOM: [
    {
      tag: "span[data-kakdela-wiki]",
      getAttrs: (element) => ({ target: element.getAttribute("data-kakdela-wiki") ?? "" }),
    },
  ],
  toDOM: (mark) => [
    "span",
    {
      "data-kakdela-wiki": mark.attrs.target,
      "data-kakdela-resolved": String(
        !mark.attrs.unavailable && (Boolean(mark.attrs.targetId) || dateKeySchema.safeParse(mark.attrs.target).success),
      ),
      role: "link",
      tabindex: "0",
      "aria-label": `${editorText("Открыть")} ${mark.attrs.target}`,
      class: "kakdela-wiki-link",
      title:
        mark.attrs.targetId && !mark.attrs.unavailable
          ? editorText("Открыть связанную заметку")
          : editorText("Открыть или связать заметку"),
    },
    0,
  ],
  parseMarkdown: {
    match: (node) => node.type === "wikiLink",
    runner: (state, node, type) => {
      state.openMark(type, { target: node.target, targetId: null });
      state.addText(node.value as string);
      state.closeMark(type);
    },
  },
  toMarkdown: {
    match: (mark) => mark.type.name === "wiki_link",
    runner: (state, mark) => {
      state.withMark(mark, "wikiLink");
    },
  },
}));

export const memberMentionSchema = $markSchema("member_mention", () => ({
  // Literal token contents: Milkdown's mark rules reject delimiters carrying
  // a code mark, while still allowing presentation marks around the token.
  code: true,
  inclusive: false,
  attrs: { value: { default: "" }, targetId: { default: null } },
  parseDOM: [
    {
      tag: "span[data-kakdela-mention]",
      getAttrs: (element) => ({ value: element.getAttribute("data-kakdela-mention") ?? "" }),
    },
  ],
  toDOM: (mark) => [
    "span",
    {
      "data-kakdela-mention": mark.attrs.value,
      class: "kakdela-member-mention",
      role: "link",
      tabindex: "0",
      "aria-label": `${editorText("Найти @")}${mark.attrs.value}`,
    },
    0,
  ],
  parseMarkdown: {
    match: (node) => node.type === "connectionSymbol" && node.kind === "mention",
    runner: (state, node, type) => {
      const value = node.value as string;
      state.openMark(type, { value: value.slice(1), targetId: null });
      state.addText(value);
      state.closeMark(type);
    },
  },
  toMarkdown: {
    match: (mark) => mark.type.name === "member_mention",
    runner: (state, mark) => {
      state.withMark(mark, "memberMention");
    },
  },
}));

export const connectionTagSchema = $markSchema("connection_tag", () => ({
  code: true,
  inclusive: false,
  attrs: { value: { default: "" } },
  parseDOM: [
    {
      tag: "span[data-kakdela-tag]",
      getAttrs: (element) => ({ value: element.getAttribute("data-kakdela-tag") ?? "" }),
    },
  ],
  toDOM: (mark) => [
    "span",
    {
      "data-kakdela-tag": mark.attrs.value,
      class: "kakdela-connection-tag",
      role: "link",
      tabindex: "0",
      "aria-label": `${editorText("Найти #")}${mark.attrs.value}`,
    },
    0,
  ],
  parseMarkdown: {
    match: (node) => node.type === "connectionSymbol" && node.kind === "tag",
    runner: (state, node, type) => {
      const value = node.value as string;
      state.openMark(type, { value: value.slice(1) });
      state.addText(value);
      state.closeMark(type);
    },
  },
  toMarkdown: {
    match: (mark) => mark.type.name === "connection_tag",
    runner: (state, mark) => {
      state.withMark(mark, "connectionSymbol");
    },
  },
}));

export const connectionMarkdown = [
  remarkWikiLinksPlugin,
  remarkSymbolsPlugin,
  wikiLinkSchema,
  memberMentionSchema,
  connectionTagSchema,
].flat();

/** Milkdown's trailing-space fast path must still escape literal wiki examples. */
export function configureConnectionMarkdown(ctx: Ctx) {
  ctx.update(remarkStringifyOptionsCtx, (previous) => {
    const previousText = previous.handlers?.text;
    return {
      ...previous,
      handlers: {
        ...previous.handlers,
        text(node, parent, state, info) {
          if (node.value.includes("[[") || node.value.includes("@"))
            return state.safe(node.value, { ...info, encode: [] });
          return previousText?.(node, parent, state, info) ?? state.safe(node.value, info);
        },
      },
    };
  });
}
