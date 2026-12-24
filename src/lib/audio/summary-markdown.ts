import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import type { Root, Definition } from "mdast";
import { parseManagedAudioHref } from "./markdown";

const parser = unified().use(remarkParse).use(remarkGfm);
const identityPattern = /^kakdela-audio:([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i;
export function audioOccurrenceId(title: string | null | undefined): string | null {
  return identityPattern.exec(title ?? "")?.[1].toLowerCase() ?? null;
}
export function audioOccurrenceTitle(id: string): string {
  return `kakdela-audio:${id}`;
}

/** Positions come from today's AST. Nested blocks deliberately require recovery:
 * inserting unindented Markdown into a list/quote can change its semantics. */
export function findSummaryAudioBlock(
  markdown: string,
  assetId: string,
  occurrenceId: string,
  options: { allowNested?: boolean } = {},
) {
  const tree = parser.parse(markdown) as Root;
  const definitions = new Map<string, Definition>();
  const collect = (node: import("mdast").Nodes) => {
    if (node.type === "definition" && !definitions.has(node.identifier)) definitions.set(node.identifier, node);
    if ("children" in node) node.children.forEach(collect);
  };
  collect(tree);
  const matches: Array<{ end: number; topLevel: boolean }> = [];
  const visit = (node: import("mdast").Nodes, topLevel: boolean) => {
    if (node.type === "paragraph" && node.children.length === 1) {
      const link = node.children[0];
      const target =
        link.type === "link" ? link : link.type === "linkReference" ? definitions.get(link.identifier) : undefined;
      if (
        target &&
        parseManagedAudioHref(target.url)?.assetId === assetId &&
        audioOccurrenceId(target.title) === occurrenceId &&
        node.position?.end.offset !== undefined
      )
        matches.push({ end: node.position.end.offset, topLevel });
    }
    if ("children" in node) for (const child of node.children) visit(child, node.type === "root");
  };
  visit(tree, false);
  return matches.length === 1 && (matches[0].topLevel || options.allowNested) ? matches[0] : null;
}
export function insertAudioSummary(
  markdown: string,
  assetId: string,
  occurrenceId: string,
  result: string,
): string | null {
  const block = findSummaryAudioBlock(markdown, assetId, occurrenceId);
  return block
    ? `${markdown.slice(0, block.end)}\n\n${result.trim()}${markdown.slice(block.end).startsWith("\n\n") ? "" : "\n\n"}${markdown.slice(block.end)}`
    : null;
}

// Only allow self-contained prose. Definitions, references, tasks and raw
// embeds could affect the meaning or bindings of the surrounding document.
export function safeSummaryInsertion(markdown: string, asset: string, occurrence: string, result: string) {
  if (
    !result.trim() ||
    markdown.includes(result.trim()) ||
    /\[\[|\/api\/|kakdela-audio:|\u0000|^\s*[-*+]\s+\[[^\]]\]/m.test(result)
  )
    return null;
  const safe = (node: import("mdast").Nodes): boolean =>
    [
      "root",
      "paragraph",
      "heading",
      "list",
      "listItem",
      "text",
      "strong",
      "emphasis",
      "delete",
      "inlineCode",
      "break",
      "blockquote",
    ].includes(node.type) &&
    !(node.type === "listItem" && node.checked != null) &&
    (!("children" in node) || node.children.every(safe));
  const tree = parser.parse(result.trim());
  if (!safe(tree)) return null;
  const next = insertAudioSummary(markdown, asset, occurrence, result);
  if (!next) return null;
  const before = parser.parse(markdown);
  const after = parser.parse(next);
  const block = findSummaryAudioBlock(markdown, asset, occurrence);
  const index = before.children.findIndex((node) => node.position?.end.offset === block?.end);
  if (index < 0) return null;
  before.children.splice(index + 1, 0, ...tree.children);
  const shape = (node: Root) => JSON.stringify(node, (key, v) => (key === "position" ? undefined : v));
  return shape(before) === shape(after) ? next : null;
}
