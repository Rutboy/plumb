import type { Root, RootContent, PhrasingContent, BlockContent, ListItem, TableCell, TableRow } from "mdast";
import { chatNoteMarkdown, publicChatNoteLink } from "@/lib/ai/chat/note-markdown";

const excluded =
  'button,input,[data-code-header],[data-code-feedback],[data-chat-return-id],[data-chat-citation],a[href^="#citation-"],[aria-hidden=true],[hidden],.sr-only,script,style';
export type ChatNoteSelection = { messageId: string; markdown: string; text: string };

/** Walk the original rendered tree, clipping every text leaf to the native
 * Range. Semantic ancestors carry structure only, never sibling content.
 * This also handles the editor's list/table wrappers and animated word spans. */
export function captureChatNoteSelection(
  root: HTMLElement,
  selection: Selection | null,
): Omit<ChatNoteSelection, "messageId"> | null {
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  function clippedText(node: Node): string {
    if (!range.intersectsNode(node)) return "";
    if (node.nodeType === Node.TEXT_NODE)
      return (node.textContent ?? "")
        .slice(
          node === range.startContainer ? range.startOffset : 0,
          node === range.endContainer ? range.endOffset : undefined,
        )
        .replace(/[\uD800-\uDFFF]/gu, "�");
    if (!(node instanceof Element) || node.matches(excluded)) return "";
    const text = Array.from(node.childNodes).map(clippedText).join("");
    return /^(P|H[1-6]|LI|BLOCKQUOTE|PRE|TR)$/.test(node.tagName)
      ? text + "\n"
      : /^(TD|TH)$/.test(node.tagName)
        ? text + "\t"
        : node.tagName === "BR"
          ? "\n"
          : text;
  }
  const selectedText = Array.from(root.childNodes).map(clippedText).join("");
  function visit(node: Node): RootContent[] {
    if (!range.intersectsNode(node)) return [];
    if (node.nodeType === Node.TEXT_NODE) {
      const value = (node.textContent ?? "")
        .slice(
          node === range.startContainer ? range.startOffset : 0,
          node === range.endContainer ? range.endOffset : undefined,
        )
        .replace(/[\uD800-\uDFFF]/gu, "�");
      return value ? [{ type: "text", value }] : [];
    }
    if (!(node instanceof Element)) return [];
    if (node.matches(excluded)) return [];
    const tag = node.tagName.toLowerCase();
    const children = Array.from(node.childNodes).flatMap(visit);
    const inline = children as PhrasingContent[];
    if (!children.length && !["hr", "br", "td", "th"].includes(tag)) return [];
    const phrasing = new Set(["text", "emphasis", "strong", "delete", "inlineCode", "link", "break"]);
    function blocks(): BlockContent[] {
      const result: BlockContent[] = [];
      let pending: PhrasingContent[] = [];
      function flush() {
        if (pending.some((n) => n.type !== "text" || n.value.trim()))
          result.push({ type: "paragraph", children: pending });
        pending = [];
      }
      for (const child of children) {
        if (phrasing.has(child.type)) pending.push(child as PhrasingContent);
        else {
          flush();
          result.push(child as BlockContent);
        }
      }
      flush();
      return result;
    }
    const literal = (nodes: RootContent[]): string =>
      nodes.map((n) => ("value" in n ? n.value : "children" in n ? literal(n.children as RootContent[]) : "")).join("");
    if (tag === "pre") {
      const code = node.querySelector("code");
      return [
        {
          type: "code",
          lang: code?.className.match(/language-([\w+#-]+)/)?.[1] ?? null,
          value: literal(children).replace(/\n$/, ""),
        },
      ];
    }
    if (tag === "code") return [{ type: "inlineCode", value: literal(children) }];
    if (/^h[1-6]$/.test(tag)) return [{ type: "heading", depth: Number(tag[1]) as 1, children: inline }];
    if (tag === "p") return [{ type: "paragraph", children: inline }];
    if (tag === "br") return [{ type: "break" }];
    if (tag === "hr") return [{ type: "thematicBreak" }];
    if (tag === "strong" || tag === "b") return [{ type: "strong", children: inline }];
    if (tag === "em" || tag === "i") return [{ type: "emphasis", children: inline }];
    if (tag === "del" || tag === "s") return [{ type: "delete", children: inline }];
    if (tag === "a")
      return publicChatNoteLink(node.getAttribute("href") ?? "")
        ? [{ type: "link", url: node.getAttribute("href")!, children: inline }]
        : children;
    if (tag === "blockquote") return [{ type: "blockquote", children: blocks() }];
    if (tag === "li")
      return [
        {
          type: "listItem",
          checked:
            node.getAttribute("data-list-kind") === "checked"
              ? true
              : node.getAttribute("data-list-kind") === "unchecked"
                ? false
                : null,
          spread: false,
          children: blocks(),
        },
      ];
    if (tag === "ol" || tag === "ul") {
      const first = Array.from(node.children)
        .filter((n) => n.tagName === "LI")
        .findIndex((n) => range.intersectsNode(n));
      return [
        {
          type: "list",
          ordered: tag === "ol",
          start: tag === "ol" ? Number(node.getAttribute("start") ?? 1) + Math.max(0, first) : null,
          spread: false,
          children: children.filter((n) => n.type === "listItem") as ListItem[],
        },
      ];
    }
    if (tag === "td" || tag === "th")
      return [
        {
          type: "tableCell",
          children: children.flatMap((n) => (n.type === "paragraph" ? n.children : [n])) as PhrasingContent[],
        },
      ];
    if (tag === "tr") {
      // Keep column alignment with empty cells, without copying their text.
      const cells = Array.from(node.children).filter((n) => /^(TD|TH)$/.test(n.tagName));
      const selectedCells = children.filter((n) => n.type === "tableCell") as TableCell[];
      let index = 0;
      return [
        {
          type: "tableRow",
          children: cells.map((cell) =>
            range.intersectsNode(cell) && !cell.matches(excluded)
              ? (selectedCells[index++] ?? { type: "tableCell", children: [] })
              : { type: "tableCell", children: [] },
          ),
        },
      ];
    }
    if (tag === "table") {
      const rows = children.filter((n) => n.type === "tableRow") as TableRow[];
      if (!rows.length) return [];
      // A selected body row must never acquire the unselected source header.
      if (!node.querySelector("thead") || !range.intersectsNode(node.querySelector("thead")!))
        rows.unshift({ type: "tableRow", children: rows[0].children.map(() => ({ type: "tableCell", children: [] })) });
      return [{ type: "table", children: rows }];
    }
    return children;
  }
  try {
    const children = Array.from(root.childNodes).flatMap(visit);
    if (!selectedText.trim() && !children.some((n) => n.type === "thematicBreak")) return null;
    // A selection wholly inside inline content still needs a paragraph root.
    const tree: Root = {
      type: "root",
      children: children.some((n) => ["text", "strong", "emphasis", "delete", "inlineCode", "link"].includes(n.type))
        ? [{ type: "paragraph", children: children as PhrasingContent[] }]
        : children,
    };
    return { markdown: chatNoteMarkdown.stringify(tree).trim(), text: selectedText };
  } catch {
    // No broadening: only allowed, already clipped text leaves are recoverable.
    const text = selectedText;
    if (!text.trim()) return null;
    return {
      markdown: chatNoteMarkdown
        .stringify({
          type: "root",
          children: [{ type: "paragraph", children: [{ type: "text", value: text }] }],
        } as Root)
        .trim(),
      text,
    };
  }
}

export function readChatNoteSelection(frame: HTMLElement, selection = window.getSelection()): ChatNoteSelection | null {
  const node = selection?.anchorNode;
  const holder = (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>("[data-answer-text]");
  const root = holder?.querySelector<HTMLElement>(".ProseMirror");
  if (!holder?.dataset.messageId || !root || !frame.contains(root)) return null;
  const captured = captureChatNoteSelection(root, selection);
  return captured ? { ...captured, messageId: holder.dataset.messageId } : null;
}
