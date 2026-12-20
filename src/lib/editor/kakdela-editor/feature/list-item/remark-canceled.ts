import type { ListItem, Paragraph, Parent, Root } from "mdast";
import type { Processor } from "unified";

declare module "mdast" {
  interface ListItem {
    canceled?: boolean;
  }
  interface ListItemData {
    kakDelaTaskOrdinal?: number;
  }
}

type Handler = (node: Paragraph, parent: Parent | undefined, state: unknown, info: unknown) => string;
type Extension = { extensions?: Extension[]; handlers?: { paragraph?: Handler } };

/** Portable NotePlan-style cancellation, shared with read-only Markdown pipelines. */
export function remarkCanceledTasks(this: Processor) {
  const data = this.data() as { toMarkdownExtensions?: Extension[] };
  const extensions = data.toMarkdownExtensions ?? (data.toMarkdownExtensions = []);
  let previous: Handler | undefined;
  const find = (extension: Extension) => {
    extension.extensions?.forEach(find);
    if (extension.handlers?.paragraph) previous = extension.handlers.paragraph;
  };
  extensions.forEach(find);
  if (previous) {
    const serialize = previous;
    // The GFM task extension writes the checkbox on the item's first paragraph.
    extensions.push({
      handlers: {
        paragraph(node, parent, state, info) {
          const value = serialize(node, parent, state, info);
          const item = parent?.type === "listItem" ? (parent as ListItem) : undefined;
          const firstContent = item?.children.find((child) => child.type !== "definition");
          return item?.canceled && firstContent === node ? value.replace(/^\[[ xX]\]/, "[-]") : value;
        },
      },
    });
  }

  return (tree: Root, file: { value: unknown }) => {
    const source = String(file.value ?? "");
    // ParserState is reused by Milkdown. Annotate the current AST instead of
    // retaining an ordinal counter on that engine state across parses.
    let ordinal = 0;
    const visit = (node: Parent) => {
      if (node.type === "listItem") {
        const item = node as ListItem;
        const first = item.children[0];
        const text = first?.type === "paragraph" ? first.children[0] : undefined;
        const offset = text?.position?.start.offset;
        if (
          text?.type === "text" &&
          /^\[-\](?:[ \t]|$)/.test(text.value) &&
          typeof offset === "number" &&
          source.slice(offset, offset + 3) === "[-]"
        ) {
          item.checked = false;
          item.canceled = true;
          item.data = { ...item.data, hProperties: { ...item.data?.hProperties, "data-canceled": "true" } };
          const removed = /^\[-\][ \t]?/.exec(text.value)![0].length;
          text.value = text.value.slice(removed);
          if (text.position) {
            text.position.start.offset = offset + removed;
            text.position.start.column += removed;
          }
          if (!text.value && first?.type === "paragraph") first.children.shift();
        }
        if (typeof item.checked === "boolean") {
          item.data = { ...item.data, kakDelaTaskOrdinal: ordinal++ };
        }
      }
      for (const child of node.children) {
        if ("children" in child) visit(child as Parent);
      }
    };
    visit(tree);
  };
}
