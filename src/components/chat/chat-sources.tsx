import { useState, useRef } from "react";
import { BookOpen, ExternalLink } from "lucide-react";
import { editorText as t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogTrigger, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { verifiedWebUrl } from "@/lib/ai/chat/web-url";
import type { ChatRun, ChatCitationDTO } from "@/lib/client/ai-chat";
import type { Components } from "react-markdown";

export function citations(row: ChatRun): ChatCitationDTO[] {
  return row.sources
    .map((s, i) => ({ ...s, kind: "web-page" as const, id: "c" + (i + 1), inline: true }))
    .filter((s) => verifiedWebUrl(s.url));
}
export function answerComponents(sources: ChatCitationDTO[], restricted: boolean): Components {
  return {
    a: ({ href, children }) => {
      const citation = sources.find((s) => href === "#citation-" + s.id);
      const url = verifiedWebUrl(citation?.url ?? href);
      if (!url || (restricted && !sources.some((s) => s.url === url)))
        return href?.startsWith("#citation-") ||
          (restricted && typeof children === "string" && children === href) ? null : (
          <>{children}</>
        );
      return (
        <a
          className={citation ? "chat-citation" : undefined}
          data-chat-citation={citation?.id}
          href={url}
          rel="noreferrer noopener"
          title={url}
        >
          {citation ? citation.title : children}
        </a>
      );
    },
  };
}
export function ChatSourcesDialog({ sources }: { sources: ChatCitationDTO[] }) {
  const [query, setQuery] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const visible = sources.filter((s) => (s.title + " " + s.url).toLowerCase().includes(query.toLowerCase()));
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) setQuery("");
      }}
    >
      <DialogTrigger asChild>
        <Button variant="ghost">
          <BookOpen aria-hidden />
          {t("Источники")} · {sources.length}
        </Button>
      </DialogTrigger>
      <DialogContent
        aria-describedby={undefined}
        className="chat-source-dialog"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          list.current?.focus({ preventScroll: true });
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("Источники ответа")}</DialogTitle>
        </DialogHeader>
        {sources.length > 8 && (
          <Input
            aria-label={t("Найти источник")}
            placeholder={t("Название или сайт")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        )}
        <ScrollArea className="chat-source-scroll min-h-0">
          <div ref={list} role="region" tabIndex={0} aria-label={t("Список источников")}>
            {visible.map((source) => (
              <Button
                asChild
                key={source.id}
                variant="ghost"
                className="h-auto min-h-control w-full justify-start whitespace-normal py-2"
              >
                <a href={source.url} rel="noreferrer noopener">
                  <span className="grid min-w-0 flex-1 gap-1 text-left">
                    <span className="break-words">{source.title}</span>
                    <span className="ui-meta truncate text-muted-foreground">{source.url}</span>
                  </span>
                  <ExternalLink aria-hidden />
                </a>
              </Button>
            ))}
            {!visible.length && <p role="status">{t("Источники не найдены.")}</p>}
          </div>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}
