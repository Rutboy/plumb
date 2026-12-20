import { getLanguage } from "@/i18n";
import { editorText } from "@/i18n";
import { attachmentUrl } from "@/platform";
import { useJournalController } from "@/components/journal/shared/journal-controller";

import { Link } from "@/navigation";
import { ChevronRight } from "lucide-react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { Children, cloneElement, isValidElement, type ReactElement, type ReactNode, useEffect, useState } from "react";
import { format } from "date-fns";
import { ru } from "date-fns/locale";
import { dateKeyToLocalDate, type DateKey } from "@/lib/date";
import {
  remarkCallout,
  remarkCanceledTasks,
  remarkMarker,
  remarkTableBreaks,
  remarkWikiLinks,
  remarkSymbols,
} from "@/lib/editor/kakdela-editor";
import { parseImageMarkdownMetadata } from "@/lib/images/markdown-size";
import type { SpaceSummary } from "@/lib/space";
import { dayPath } from "@/lib/app-view";

function tableCellContent(children: ReactNode): ReactNode {
  const content = Children.toArray(children);
  return content.length === 1 && content[0] === "<br />" ? null : children;
}

type MarkdownElement = ReactElement<{
  checked?: boolean;
  children?: ReactNode;
  type?: string;
}>;

function isMarkdownTag(child: ReactNode, tag: "input" | "ol" | "p" | "ul"): child is MarkdownElement {
  return isValidElement(child) && child.type === tag;
}

function directTaskCheckboxState(children: ReactNode): boolean | null {
  for (const child of Children.toArray(children)) {
    if (isMarkdownTag(child, "input") && child.props.type === "checkbox") {
      return child.props.checked === true;
    }
    if (!isValidElement(child) || isMarkdownTag(child, "ol") || isMarkdownTag(child, "ul")) continue;
    const state = directTaskCheckboxState((child as MarkdownElement).props.children);
    if (state != null) return state;
  }
  return null;
}

function taskItemContent(children: ReactNode, checked: boolean): ReactNode {
  const className = checked ? "task-list-item-content task-list-item-content-checked" : "task-list-item-content";
  const result: ReactNode[] = [];
  let inline: ReactNode[] = [];
  let segment = 0;
  const flushInline = () => {
    if (inline.length === 0) return;
    const hasVisibleContent = inline.some((child) => typeof child !== "string" || child.trim().length > 0);
    if (!hasVisibleContent) {
      inline = [];
      return;
    }
    result.push(
      <span className={className} key={`task-content-${segment}`}>
        {inline}
      </span>,
    );
    segment += 1;
    inline = [];
  };

  for (const child of Children.toArray(children)) {
    if (isMarkdownTag(child, "ol") || isMarkdownTag(child, "ul")) {
      flushInline();
      result.push(child);
      continue;
    }
    if (isMarkdownTag(child, "p")) {
      flushInline();
      result.push(cloneElement(child, {}, <span className={className}>{child.props.children}</span>));
      continue;
    }
    inline.push(child);
  }
  flushInline();
  return result;
}

const markdownComponents: Components = {
  li: ({ children, node, ...props }) => {
    const checked = directTaskCheckboxState(children);
    const canceled = node?.properties?.["data-canceled"] === true || node?.properties?.["data-canceled"] === "true";
    return <li {...props}>{checked == null ? children : taskItemContent(children, checked || canceled)}</li>;
  },
  table: ({ node, ...props }) => {
    void node;
    return (
      <div className="markdown-table-scroll">
        <table {...props} />
      </div>
    );
  },
  th: ({ children, node, ...props }) => {
    void node;
    return <th {...props}>{tableCellContent(children)}</th>;
  },
  td: ({ children, node, ...props }) => {
    void node;
    return <td {...props}>{tableCellContent(children)}</td>;
  },
};

function FeedImage({ href, ...props }: React.ComponentProps<"img"> & { href: string }) {
  const [src, setSrc] = useState("");
  useEffect(() => {
    let active = true;
    void attachmentUrl(href, "image")
      .then((v) => {
        if (active) setSrc(v);
      })
      .catch(() => {
        if (active) setSrc("");
      });
    return () => {
      active = false;
    };
  }, [href]);
  return src ? <img {...props} src={src} /> : <span>{props.alt}</span>;
}
const feedMarkdownComponents: Components = {
  ...markdownComponents,
  a: function FeedMarkdownLink({ node, ...props }) {
    void node;
    return <a {...props} />;
  },
  img: function FeedMarkdownImage({ node, src, alt, ...props }) {
    void node;
    const metadata = parseImageMarkdownMetadata(alt);
    return (
      <FeedImage
        {...props}
        alt={metadata.alt}
        href={typeof src === "string" ? src : ""}
        style={
          metadata.displayWidth === null
            ? props.style
            : {
                ...props.style,
                width: `${metadata.displayWidth}px`,
                maxWidth: "100%",
                height: "auto",
              }
        }
      />
    );
  },
};

export function Feed({
  from,
  to,
  title,
  subtitle,
  emptyText = editorText("Здесь пока нет записей."),
  space,
}: {
  from: DateKey;
  to: DateKey;
  title: string;
  subtitle?: string;
  emptyText?: string;
  space?: SpaceSummary;
}) {
  const notes = useJournalController()
    .notes.filter((n) => n.date >= from && n.date <= to && n.content.trim())
    .sort((a, b) => a.date.localeCompare(b.date));
  return (
    <section className="feed">
      <header className="content-header">
        <div>
          <h1>{title}</h1>
          {subtitle && <p className="content-subtitle">{subtitle}</p>}
        </div>
      </header>
      {notes?.length === 0 && <p className="empty-feed">{emptyText}</p>}
      {notes?.map((note) => (
        <article className="feed-entry" key={note.date}>
          <Link href={space ? dayPath(space, note.date) : `/day/${note.date}`} className="feed-date">
            {format(dateKeyToLocalDate(note.date), "d MMMM, EEEE", { locale: getLanguage() === "ru" ? ru : undefined })}
            <ChevronRight className="feed-date-icon" size={16} aria-hidden="true" />
          </Link>
          <div className="prose">
            <ReactMarkdown
              remarkPlugins={[
                remarkGfm,
                remarkCanceledTasks,
                remarkMarker,
                remarkCallout,
                remarkTableBreaks,
                remarkWikiLinks,
                remarkSymbols,
              ]}
              components={feedMarkdownComponents}
            >
              {note.content}
            </ReactMarkdown>
          </div>
        </article>
      ))}
    </section>
  );
}
