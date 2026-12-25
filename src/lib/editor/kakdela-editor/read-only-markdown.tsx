import { verifiedWebUrl } from "@/lib/ai/chat/web-url";
import { editorText as t } from "@/i18n";
("use client");

import { useLayoutEffect, useRef } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Root, Element } from "hast";
import { Dot } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import "./read-only-markdown.css";

// Match the editor's label/content layout while retaining native list semantics.
// Only presentation is reused: no editable engine, NodeViews or persistence.
function editorLists() {
  return (tree: Root) => {
    function visit(parent: Root | Element) {
      if (parent.type === "element" && (parent.tagName === "ol" || parent.tagName === "ul")) {
        let index = Number(parent.properties.start ?? 1);
        for (const item of parent.children) {
          if (item.type !== "element" || item.tagName !== "li") continue;
          const input = item.children
            .flatMap((child) => (child.type === "element" && child.tagName === "p" ? child.children : [child]))
            .find((child) => child.type === "element" && child.tagName === "input");
          item.properties.dataListKind =
            input?.type === "element"
              ? input.properties.checked
                ? "checked"
                : "unchecked"
              : parent.tagName === "ol"
                ? "ordered"
                : "bullet";
          item.properties.dataListLabel = `${index++}.`;
          const blocks: Element["children"] = [];
          let inline: Element["children"] = [];
          const flush = () => {
            if (inline.length) {
              blocks.push({ type: "element", tagName: "p", properties: {}, children: inline });
              inline = [];
            }
          };
          for (const child of item.children) {
            if (child.type === "element" && ["p", "ul", "ol", "blockquote", "pre"].includes(child.tagName)) {
              flush();
              blocks.push(child);
            } else if (!(child.type === "text" && !child.value.trim() && !inline.length)) inline.push(child);
          }
          flush();
          item.children = blocks;
        }
      }
      for (const child of parent.children) if (child.type === "element") visit(child);
    }
    visit(tree);
  };
}

function streamWords() {
  return (tree: Root) => {
    function visit(parent: Root | Element) {
      parent.children = parent.children.flatMap((child): Element["children"] => {
        if (child.type === "text") {
          // Markdown's separators between blocks must remain whitespace: an
          // animated span there would create an extra anonymous line box.
          if (!child.value.trim())
            return parent.type === "root" ||
              ["ul", "ol", "li", "blockquote", "table", "thead", "tbody", "tr"].includes(parent.tagName)
              ? []
              : [child];
          const sourceStart = child.position?.start.offset,
            sourceEnd = child.position?.end.offset;
          let offset =
            sourceStart !== undefined && sourceEnd !== undefined && sourceEnd - sourceStart === child.value.length
              ? sourceStart
              : undefined;
          return (child.value.match(/\S+\s*|^\s+/g) ?? []).map((value) => {
            const start = offset;
            if (offset !== undefined) offset += value.length;
            return {
              type: "element" as const,
              tagName: "span",
              properties: { className: ["kakdela-readonly-word"], "data-stream-offset": start ?? -1 },
              children: [{ type: "text" as const, value }],
            };
          });
        }
        // Code spacing and URLs stay literal. Citation links are whole controls.
        if (child.type === "element") {
          if (!["code", "pre", "a"].includes(child.tagName)) visit(child);
          return [child];
        }
        return [];
      });
    }
    visit(tree);
  };
}
const readOnlyComponents: Components = {
  pre: ({ children }) => (
    <pre tabIndex={0} aria-label={t("Блок кода")}>
      {children}
    </pre>
  ),
  table: ({ children }) => (
    <div className="milkdown-table-block">
      <div className="table-wrapper" tabIndex={0} role="region" aria-label={t("Таблица")}>
        <table className="children">{children}</table>
      </div>
    </div>
  ),
  th: ({ children }) => (
    <th>
      <p>{children}</p>
    </th>
  ),
  td: ({ children }) => (
    <td>
      <p>{children}</p>
    </td>
  ),
  ul: ({ children }) => (
    <ul className="milkdown-list-item-block" role="list">
      {children}
    </ul>
  ),
  ol: ({ children, start }) => (
    <ol className="milkdown-list-item-block" role="list" start={start}>
      {children}
    </ol>
  ),
  li: ({ children, node }) => {
    const kind = String(node?.properties.dataListKind ?? "bullet");
    const task = kind === "checked" || kind === "unchecked";
    return (
      <li className="list-item" data-list-kind={kind}>
        <div className="label-wrapper" aria-hidden={!task || undefined}>
          {kind === "ordered" ? (
            <span className="milkdown-icon label ordered readonly">{String(node?.properties.dataListLabel)}</span>
          ) : (
            <span className={`milkdown-icon label ${kind} readonly`}>
              {task ? (
                <Checkbox
                  disabled
                  aria-disabled="true"
                  checked={kind === "checked"}
                  aria-label={kind === "checked" ? t("Завершённая задача") : t("Незавершённая задача")}
                />
              ) : (
                <Dot strokeWidth={4} className="fill-none" aria-hidden="true" />
              )}
            </span>
          )}
        </div>
        <div className="children">
          <div className="content-dom">{children}</div>
        </div>
      </li>
    );
  },
  input: () => null,
  a: ({ children, href }) =>
    verifiedWebUrl(href) ? (
      <a href={verifiedWebUrl(href)!} rel="noopener noreferrer">
        {children}
      </a>
    ) : (
      <>{children}</>
    ),
  img: ({ alt }) => <span>{alt ? "[" + t("Изображение") + " · " + alt + "]" : t("[Изображение]")}</span>,
};

export function KakDelaReadOnlyMarkdown({
  text,
  components,
  streaming = false,
}: {
  text: string;
  components?: Components;
  streaming?: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const committedText = useRef("");
  const seen = useRef(new WeakSet<HTMLElement>());
  useLayoutEffect(() => {
    const appendOnly = text.startsWith(committedText.current);
    const boundary = appendOnly ? committedText.current.length : text.length;
    committedText.current = text;
    const animate = streaming && !window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    for (const word of root.current?.querySelectorAll<HTMLElement>(".kakdela-readonly-word") ?? []) {
      if (!streaming || !appendOnly) word.removeAttribute("data-reveal");
      if (seen.current.has(word)) continue;
      seen.current.add(word);
      // Closing Markdown can remount an old word under a new emphasis/list node.
      // Unknown/decoded positions and replaced text stay visible without replay.
      const offset = Number(word.dataset.streamOffset);
      if (!animate || !Number.isFinite(offset) || offset < boundary) continue;
      const finish = () => {
        word.removeAttribute("data-reveal");
        word.removeEventListener("animationend", finish);
        word.removeEventListener("animationcancel", finish);
      };
      word.addEventListener("animationend", finish);
      word.addEventListener("animationcancel", finish);
      word.setAttribute("data-reveal", "");
    }
  }, [text, streaming]);
  return (
    <div
      ref={root}
      className={`kakdela-editor kakdela-readonly-markdown${streaming ? " kakdela-readonly-streaming" : ""}`}
    >
      <div className="milkdown">
        <div className="ProseMirror">
          <ReactMarkdown
            skipHtml
            remarkPlugins={[remarkGfm]}
            rehypePlugins={[editorLists, streamWords]}
            components={components ? { ...readOnlyComponents, ...components } : readOnlyComponents}
          >
            {text}
          </ReactMarkdown>
        </div>
      </div>
    </div>
  );
}
