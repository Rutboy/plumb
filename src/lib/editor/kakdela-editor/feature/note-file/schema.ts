import { $nodeSchema, $remark } from "@milkdown/kit/utils";
import type { Nodes, Root, RootContent } from "mdast";
import { NOTE_FILE_LINK_TITLE, noteFileHref, parseNoteFileHref, readNoteFileBlock } from "@/lib/note-files/markdown";
import { noteFileResponseSchema } from "@/lib/note-files/contract";

export function noteFileAttrs(receipt: string) {
  const file = noteFileResponseSchema.parse(JSON.parse(receipt));
  return { src: noteFileHref(file.assetId), label: file.name };
}

const remarkNoteFile = () => (tree: Root) => {
  const visit = (node: Nodes) => {
    if (!("children" in node)) return;
    node.children.forEach((child, index) => {
      const file = readNoteFileBlock(child);
      if (file)
        (node.children as RootContent[])[index] = {
          type: "kakdelaNoteFile",
          src: file.href,
          label: file.name,
        } as unknown as RootContent;
      else visit(child);
    });
  };
  visit(tree);
};

export const noteFileRemarkPlugin = $remark("kakdelaNoteFile", () => remarkNoteFile);
export const noteFileSchema = $nodeSchema("note-file", () => ({
  group: "block",
  atom: true,
  draggable: true,
  selectable: true,
  attrs: {
    src: { default: "", validate: "string" },
    label: { default: "", validate: "string" },
    uploadAnchor: { default: "", validate: "string" },
  },
  parseDOM: [
    {
      tag: "div[data-kakdela-note-file]",
      getAttrs(dom) {
        const anchor = dom.querySelector("a[href]");
        const src = anchor?.getAttribute("href") ?? "";
        return parseNoteFileHref(src) ? { src, label: anchor?.textContent ?? "" } : false;
      },
    },
  ],
  toDOM: (node) => ["div", { "data-kakdela-note-file": "" }, ["a", { href: node.attrs.src }, node.attrs.label]],
  parseMarkdown: {
    match: (node) => node.type === "kakdelaNoteFile",
    runner: (state, node, type) => {
      state.addNode(type, { src: node.src, label: node.label });
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === "note-file",
    runner: (state, node) => {
      if (!parseNoteFileHref(node.attrs.src)) return;
      state.openNode("paragraph");
      state
        .openNode("link", undefined, { url: node.attrs.src, title: NOTE_FILE_LINK_TITLE })
        .addNode("text", undefined, node.attrs.label)
        .closeNode();
      state.closeNode();
    },
  },
}));
