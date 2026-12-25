import { editorText as t } from "@/i18n";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkStringify from "remark-stringify";
import type { Root, RootContent, PhrasingContent } from "mdast";
import type { ChatCitationDTO } from "@/lib/client/ai-chat";
import { verifiedWebUrl } from "./web-url";

export const chatNoteMarkdown = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkStringify, { bullet: "-", fences: true, listItemIndent: "one" });

// Presentation-only labels may describe a proposed source without extending
// the persisted Chat protocol. Export still uses this one safe serializer.
export type ChatNoteCitationView = ChatCitationDTO;

function markdownDefinitions(tree: Root) {
  const definitions = new Map<string, Extract<RootContent, { type: "definition" }>>();
  function visit(node: RootContent | Root) {
    if (node.type === "definition" && !definitions.has(node.identifier.toLowerCase()))
      definitions.set(node.identifier.toLowerCase(), node);
    if ("children" in node) for (const child of node.children) visit(child as RootContent);
  }
  visit(tree);
  return definitions;
}

export function publicChatNoteLink(url: string) {
  return !!verifiedWebUrl(url);
}

/** Parse the saved source, never rendered HTML. Keep literal code untouched. */
export function prepareChatNoteMarkdown(
  markdown: string,
  citations: readonly ChatNoteCitationView[] = [],
  fullAnswer = false,
  restrictLinks = false,
): string {
  const tree = chatNoteMarkdown.parse(markdown) as Root;
  const web = citations.filter((citation) => citation.kind === "web-page" && verifiedWebUrl(citation.url));
  const used = new Set<string>();
  const definitions = markdownDefinitions(tree);
  function clean(nodes: RootContent[]): RootContent[] {
    return nodes.flatMap((node): RootContent[] => {
      if (node.type === "html" || node.type === "definition") return [];
      if (node.type === "linkReference") {
        const definition = definitions.get(node.identifier.toLowerCase());
        return clean(definition ? [{ type: "link", url: definition.url, children: node.children }] : node.children);
      }
      if (node.type === "image" || node.type === "imageReference")
        return node.alt ? [{ type: "text", value: node.alt }] : [];
      if (node.type === "link" && /^#citation-/i.test(node.url)) {
        const local = citations.find((c) => c.kind !== "web-page" && "#citation-" + c.id === node.url);
        if (local) return [{ type: "text", value: local.title }];
        const citation = web.find((citation) => `#citation-${citation.id}` === node.url);
        if (!citation?.url) return [];
        if (citation.kind === "web-page" && citation.inline !== true) return clean(node.children);
        used.add(citation.url);
        node.url = citation.url;
      }
      if (node.type === "link") {
        const url = verifiedWebUrl(node.url);
        if (url && web.some((citation) => citation.url === url)) used.add(url);
      }
      if ("children" in node) node.children = clean(node.children as RootContent[]) as typeof node.children;
      if (
        node.type === "link" &&
        (!publicChatNoteLink(node.url) || (restrictLinks && !web.some((c) => c.url === verifiedWebUrl(node.url))))
      ) {
        // A private autolink has no independent label to preserve. Unwrapping
        // it would still export the URL itself as visible text.
        return node.children.every((child) => child.type === "text") &&
          node.children
            .map((child) => (child.type === "text" ? child.value : ""))
            .join("")
            .trim() === node.url
          ? []
          : node.children;
      }
      return [node];
    });
  }
  tree.children = clean(tree.children);
  if (fullAnswer) {
    const remaining = web.filter((citation) => citation.url && !used.has(citation.url));
    if (remaining.length)
      tree.children.push(
        { type: "heading", depth: 2, children: [{ type: "text", value: t("Веб-источники") }] },
        {
          type: "list",
          ordered: false,
          spread: false,
          children: remaining.map((citation) => ({
            type: "listItem",
            spread: false,
            children: [
              {
                type: "paragraph",
                children: [{ type: "link", url: citation.url!, children: [{ type: "text", value: citation.title }] }],
              },
            ],
          })),
        },
      );
  }
  return chatNoteMarkdown.stringify(tree).trim();
}

export function suggestedChatNoteTitle(markdown: string): string {
  const tree = chatNoteMarkdown.parse(markdown) as Root;
  const node = tree.children.find((n) => n.type === "heading") ?? tree.children.find((n) => n.type === "paragraph");
  function text(node: RootContent | PhrasingContent): string {
    return "value" in node ? node.value : "children" in node ? node.children.map(text).join("") : "";
  }
  return (
    (node ? text(node) : t("Заметка из Чата"))
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 200)
      .replace(/[\uD800-\uDFFF]/gu, "�") || t("Заметка из Чата")
  );
}
