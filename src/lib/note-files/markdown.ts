import type { Link, Nodes, Paragraph, Root } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkStringify from "remark-stringify";
import { unified } from "unified";
import { z } from "zod";

export const NOTE_FILE_LINK_TITLE = "kakdela-file-v1";
const routePrefix = "/api/note-files/";
const uuid = z.uuid();
const markdown = unified().use(remarkParse).use(remarkGfm).use(remarkStringify);

export interface NoteFileReference {
  id: string;
  href: string;
  name: string;
}

export function noteFileHref(id: string): string {
  return routePrefix + uuid.parse(id).toLowerCase();
}

export function parseNoteFileHref(href: string): string | null {
  if (!href.startsWith(routePrefix)) return null;
  const result = uuid.safeParse(href.slice(routePrefix.length));
  return result.success ? result.data.toLowerCase() : null;
}

function createFileLink(id: string, name: string): Link {
  return {
    type: "link",
    url: noteFileHref(id),
    title: NOTE_FILE_LINK_TITLE,
    children: [{ type: "text", value: name }],
  };
}

export function formatNoteFileMarkdown(id: string, name: string): string {
  return markdown.stringify({ type: "root", children: [{ type: "paragraph", children: [createFileLink(id, name)] }] });
}

export function readNoteFileBlock(node: Nodes): NoteFileReference | null {
  if (node.type !== "paragraph" || node.children.length !== 1) return null;
  const link = node.children[0];
  if (link.type !== "link" || link.title !== NOTE_FILE_LINK_TITLE) return null;
  const id = parseNoteFileHref(link.url);
  return id ? { id, href: link.url, name: link.children.map(labelText).join("") } : null;
}

function labelText(node: Nodes): string {
  if ("value" in node && typeof node.value === "string") return node.value;
  if ("alt" in node) return node.alt ?? "";
  if (!("children" in node)) return "";
  const text = node.children.map(labelText).join("");
  return String(node.type) === "marker" ? `==${text}==` : text;
}

function visitFileBlocks(
  node: Nodes,
  visit: (reference: NoteFileReference, link: Link, block: Paragraph) => boolean,
): void {
  if (!("children" in node)) return;
  // Retain every ordinary block, including links inside code and inline text.
  node.children = node.children.filter((child) => {
    const reference = readNoteFileBlock(child);
    if (reference && child.type === "paragraph") return visit(reference, child.children[0] as Link, child);
    visitFileBlocks(child, visit);
    return true;
  }) as typeof node.children;
}

function parse(source: string): Root | null {
  // CommonMark can decode escapes and character references in a link destination.
  return source.includes(routePrefix) || /[&\\]/.test(source) ? markdown.parse(source) : null;
}

export function collectNoteFileReferences(source: string): NoteFileReference[] {
  const tree = parse(source);
  const references: NoteFileReference[] = [];
  if (tree)
    visitFileBlocks(tree, (reference) => {
      references.push(reference);
      return true;
    });
  return references;
}

/** Keep untouched Markdown verbatim and expose original offsets for derived metadata. */
export function omitPrivateNoteFileBlocks(source: string) {
  const tree = parse(source);
  const ranges: Array<{ from: number; to: number }> = [];
  if (tree)
    visitFileBlocks(tree, (_reference, _link, block) => {
      const from = block.position?.start.offset;
      const to = block.position?.end.offset;
      if (from !== undefined && to !== undefined) ranges.push({ from, to });
      return true;
    });
  if (!ranges.length) return { markdown: source, ranges };
  const visible: string[] = [];
  let cursor = 0;
  for (const { from, to } of ranges) {
    visible.push(source.slice(cursor, from));
    cursor = to;
  }
  visible.push(source.slice(cursor));
  return { markdown: visible.join(""), ranges };
}

export function projectNoteFileMarkdown(
  source: string,
  hrefFor: (reference: NoteFileReference) => string | null,
): string {
  const tree = parse(source);
  if (!tree) return source;
  let changed = false;
  visitFileBlocks(tree, (reference, link) => {
    changed = true;
    const href = hrefFor(reference);
    if (href === null) return false;
    link.url = href;
    link.title = undefined;
    return true;
  });
  return changed ? markdown.stringify(tree) : source;
}
