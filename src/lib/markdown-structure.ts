import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import type { Root, RootContent } from "mdast";

type SourceRange = { from: number; to: number };
type MarkdownStructure = { images: Array<SourceRange & { alt: string }>; tableCells: SourceRange[] };
const parser = unified().use(remarkParse).use(remarkGfm);
let cached: { markdown: string; structure: MarkdownStructure } | undefined;

/** CommonMark/GFM source ranges keep literals in image labels out of identity ordinals. */
export function markdownStructure(markdown: string): MarkdownStructure {
  if (cached?.markdown === markdown) return cached.structure;
  const structure: MarkdownStructure = { images: [], tableCells: [] };
  if (markdown.includes("![") || markdown.includes("|")) {
    const tree = parser.parse(markdown) as Root;
    const visit = (node: Root | RootContent) => {
      const from = node.position?.start.offset;
      const to = node.position?.end.offset;
      if (from !== undefined && to !== undefined) {
        if (node.type === "image" || node.type === "imageReference")
          structure.images.push({ from, to, alt: node.alt ?? "" });
        if (node.type === "tableCell") structure.tableCells.push({ from, to });
      }
      if ("children" in node) for (const child of node.children) visit(child as RootContent);
    };
    visit(tree);
  }
  cached = { markdown, structure };
  return structure;
}

/** GFM removes one escape layer before a cell's Wiki-link grammar runs. */
export function decodeTableWikiBody(value: string): { text: string; offsets: number[] } {
  let text = "";
  const offsets: number[] = [];
  for (let index = 0; index < value.length; index += 1) {
    offsets.push(index);
    if (value[index] === "\\" && (value[index + 1] === "|" || value[index + 1] === "\\")) {
      text += value[index + 1];
      index += 1;
    } else text += value[index];
  }
  return { text, offsets };
}
