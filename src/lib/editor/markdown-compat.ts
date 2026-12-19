import type { Root } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkStringify from "remark-stringify";
import { unified } from "unified";
import { remarkCallout, remarkMarker } from "@/lib/editor/kakdela-editor";

type PositionedNode = {
  type: string;
  value?: string;
  children?: PositionedNode[];
  position?: {
    start: { offset?: number };
    end: { offset?: number };
  };
};

const htmlBreakPattern = /^<br(?:\s[^>]*)?\s*\/?>$/i;
const markdownProcessor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkMarker)
  .use(remarkCallout)
  .use(remarkStringify);

/**
 * Milkdown 7.22.1 drops every raw HTML `<br>` while parsing (milkdown#2428).
 * Upstream only intends to drop editor placeholder breaks. Preserve authored
 * inline breaks as ordinary Markdown hard breaks until a fixed release lands.
 *
 * Parsing first is important: a regexp over the whole source would also alter
 * fenced code and inline code, which are user data rather than HTML nodes.
 */
export function prepareMarkdownForMilkdown(markdown: string): string {
  const tree = markdownProcessor.parse(markdown) as Root & PositionedNode;
  const replacements: Array<{ from: number; to: number; value: string }> = [];

  const visit = (node: PositionedNode, parent?: PositionedNode, inTable = false) => {
    inTable ||= node.type === "table";
    // GFM requires content after a task marker. Accept the portable shorthand
    // for an empty task by supplying Milkdown's ordinary empty-paragraph
    // placeholder. Work only on a list item's first paragraph, and check the
    // source spelling so escaped brackets and code remain literal text.
    if (
      node.type === "paragraph" &&
      parent?.type === "listItem" &&
      parent.children?.[0] === node &&
      node.children?.length === 1
    ) {
      const child = node.children[0];
      const from = child.position?.start.offset;
      const to = child.position?.end.offset;
      if (
        child.type === "text" &&
        /^\[[ xX-]\]$/.test(child.value ?? "") &&
        typeof from === "number" &&
        typeof to === "number" &&
        markdown.slice(from, to) === child.value
      ) {
        replacements.push({ from: to, to, value: " <br />" });
      }
    }
    const placeholderBreak = Boolean(
      parent && (parent.type === "paragraph" || parent.type === "tableCell") && parent.children?.length === 1,
    );
    if (
      !inTable &&
      node.type === "html" &&
      typeof node.value === "string" &&
      htmlBreakPattern.test(node.value) &&
      parent?.type !== "root" &&
      !placeholderBreak
    ) {
      const from = node.position?.start.offset;
      const to = node.position?.end.offset;
      if (typeof from === "number" && typeof to === "number") {
        // Reuse a following source newline when present. Otherwise introduce
        // one so the replacement has hard-break semantics instead of a slash.
        const followedByNewline = markdown[to] === "\n" || markdown.slice(to, to + 2) === "\r\n";
        replacements.push({ from, to, value: followedByNewline ? "\\" : "\\\n" });
      }
    }

    node.children?.forEach((child) => visit(child, node, inTable));
  };

  visit(tree);
  if (replacements.length === 0) return markdown;

  let result = markdown;
  for (const replacement of replacements.sort((left, right) => right.from - left.from)) {
    result = result.slice(0, replacement.from) + replacement.value + result.slice(replacement.to);
  }
  return result;
}
