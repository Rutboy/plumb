// Adapted from @milkdown/components 7.22.1 (MIT); see ../../LICENSE.crepe.
import type { Node as MarkdownNode } from "@milkdown/kit/transformer";

import { expectDomTypeError } from "@milkdown/kit/exception";
import { $nodeSchema, $remark } from "@milkdown/kit/utils";

type ImageMarkdownNode = MarkdownNode & {
  type: string;
  children?: ImageMarkdownNode[];
  url?: unknown;
  alt?: unknown;
  title?: unknown;
};

function convertStandaloneImages(node: ImageMarkdownNode): void {
  const children = node.children;
  if (!children) return;
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index]!;
    if (child.type === "paragraph" && child.children?.length === 1 && child.children[0]?.type === "image") {
      const image = child.children[0];
      children.splice(index, 1, {
        type: "image-block",
        url: image.url,
        alt: image.alt,
        title: image.title,
      } as ImageMarkdownNode);
      continue;
    }
    convertStandaloneImages(child);
  }
}

export const remarkImageBlockPlugin = $remark(
  "kakdela-image-block",
  () => () => (tree) => convertStandaloneImages(tree as ImageMarkdownNode),
);

export const IMAGE_DATA_TYPE = "image-block";

export const imageBlockSchema = $nodeSchema("image-block", () => ({
  inline: false,
  group: "block",
  selectable: true,
  draggable: true,
  isolating: true,
  marks: "",
  atom: true,
  priority: 100,
  attrs: {
    src: { default: "", validate: "string" },
    alt: { default: "", validate: "string" },
    caption: { default: "", validate: "string" },
    ratio: { default: 1, validate: "number" },
  },
  parseDOM: [
    {
      tag: `img[data-type="${IMAGE_DATA_TYPE}"]`,
      getAttrs(dom) {
        if (!(dom instanceof HTMLElement)) throw expectDomTypeError(dom);
        return {
          src: dom.getAttribute("src") || "",
          alt: dom.getAttribute("alt") || "",
          caption: dom.getAttribute("caption") || "",
          ratio: Number(dom.getAttribute("ratio") ?? 1),
        };
      },
    },
  ],
  toDOM: (node) => ["img", { "data-type": IMAGE_DATA_TYPE, ...node.attrs }],
  parseMarkdown: {
    match: ({ type }) => type === "image-block",
    runner(state, node, type) {
      const alt = typeof node.alt === "string" ? node.alt : "";
      let ratio = Number(alt || 1);
      if (Number.isNaN(ratio) || ratio === 0) ratio = 1;
      state.addNode(type, {
        src: typeof node.url === "string" ? node.url : "",
        alt: alt && !Number.isFinite(Number(alt)) ? alt : "",
        caption: typeof node.title === "string" ? node.title : "",
        ratio,
      });
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === "image-block",
    runner(state, node) {
      state.openNode("paragraph");
      state.addNode("image", undefined, undefined, {
        title: node.attrs.caption || undefined,
        url: node.attrs.src,
        alt: node.attrs.alt || Number.parseFloat(node.attrs.ratio).toFixed(2),
      });
      state.closeNode();
    },
  },
}));
