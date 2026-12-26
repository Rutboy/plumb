import { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider } from "@/components/ui/tooltip";
import { chatRequest } from "@/platform";
import type { ChatTarget } from "@/lib/client/ai-chat";
import { useEffect, useState, useRef } from "react";
import { BookOpen, ArrowUpRight, Lock } from "lucide-react";
import { getLanguage, editorText as t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Item, ItemContent, ItemDescription, ItemGroup, ItemSeparator, ItemTitle } from "@/components/ui/item";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogTrigger, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { verifiedWebUrl } from "@/lib/ai/chat/web-url";
import type { ChatRun, ChatCitationDTO } from "@/lib/client/ai-chat";
import { chatNoteMarkdown } from "@/lib/ai/chat/note-markdown";
import type { Root, RootContent } from "mdast";
import type { Components } from "react-markdown";

export function citations(row: ChatRun): ChatCitationDTO[] {
  if (!row.sources.length) return [];
  const links = new Set<string>();
  const references = new Set<string>();
  const definitions = new Map<string, string>();
  function visit(node: Root | RootContent) {
    if (node.type === "link") links.add(node.url);
    if (node.type === "linkReference") references.add(node.identifier);
    if (node.type === "definition" && !definitions.has(node.identifier)) definitions.set(node.identifier, node.url);
    if ("children" in node) for (const child of node.children) visit(child as RootContent);
  }
  visit(chatNoteMarkdown.parse(row.answer) as Root);
  for (const key of references) {
    const url = definitions.get(key);
    if (url) links.add(url);
  }
  return row.sources.flatMap<ChatCitationDTO>((s, index) => {
    const id = "c" + (index + 1);
    if (!links.has("#citation-" + id) && (!s.url || !links.has(s.url))) return [];
    if ("kind" in s)
      return [
        {
          ...s,
          run: row.run,
          index,
          id,
          inline: true,
          title:
            s.kind === "memory" ? t("Память") : s.kind === "aggregate" ? t("Подсчёт") : s.title || t("Рабочие данные"),
        },
      ];
    return verifiedWebUrl(s.url) ? [{ ...s, kind: "web-page", id, inline: true }] : [];
  });
}
type Open = (source: ChatCitationDTO) => void;
const preferenceLabels: Record<string, string> = {
  SHORT: "Короткие ответы",
  DETAILED: "Подробные ответы",
  RUSSIAN: "Ответы на русском языке",
  ENGLISH: "Ответы на английском языке",
  LISTS: "Ответы списком",
  PROSE: "Ответы связным текстом",
};

type LocalSourceReference = Extract<ChatCitationDTO, { run: string }>;
function useLiveSource(source: LocalSourceReference) {
  const [target, setTarget] = useState<ChatTarget | null>();
  const { run, index } = source;
  useEffect(() => {
    let seq = 0;
    function load() {
      const request = ++seq;
      setTarget(undefined);
      chatRequest({ kind: "source", run, index })
        .then((value) => {
          if (request === seq) setTarget(value);
        })
        .catch(() => {
          if (request === seq) setTarget(null);
        });
    }
    load();
    const recheck = () => {
      if (document.visibilityState === "visible") load();
    };
    document.addEventListener("visibilitychange", recheck);
    window.addEventListener("memory-change", load);
    window.addEventListener("chat-commit", load);
    window.addEventListener("focus", load);
    return () => {
      seq++;
      document.removeEventListener("visibilitychange", recheck);
      window.removeEventListener("memory-change", load);
      window.removeEventListener("chat-commit", load);
      window.removeEventListener("focus", load);
    };
  }, [run, index]);
  return target;
}

function LockedMemory({ id }: { id?: string }) {
  const [show, setShow] = useState(false);
  return (
    <TooltipProvider>
      <Tooltip open={show} onOpenChange={setShow}>
        <TooltipTrigger asChild>
          <Button
            type="button"
            className="chat-citation"
            data-chat-citation={id}
            size="compact"
            variant="link"
            onClick={() => setShow(true)}
            aria-label={t("Источник недоступен")}
          >
            <Lock aria-hidden />
            {t("Память")}
          </Button>
        </TooltipTrigger>
        <TooltipContent>{t("Источник недоступен")}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

function MemoryAnchor({
  source,
  sources,
  open,
}: {
  source: LocalSourceReference;
  sources: ChatCitationDTO[];
  open?: Open;
}) {
  const target = useLiveSource(source);
  if (target === null) return <LockedMemory id={source.id} />;
  return <ChatSourcesDialog sources={sources} open={open} trigger={source.id} />;
}

// The reference list uses one Item layout. Resolve memory at display time
// so a retired excerpt cannot be reconstructed from chat history.
function SourceItem({
  source,
  open,
  target,
  spaceLabel,
}: {
  source: ChatCitationDTO;
  open?: Open;
  target?: ChatTarget;
  spaceLabel?: string;
}) {
  const memory = target?.memory;
  const web = source.kind === "web-page";
  const url = web ? verifiedWebUrl(source.url) : undefined;
  const navigable = web
    ? !!url
    : source.kind === "memory"
      ? !!target?.note
      : !["aggregate", "space"].includes(source.kind);
  const date =
    memory && Number.isFinite(new Date(memory.updated * 1000).getTime())
      ? new Intl.DateTimeFormat(getLanguage() === "ru" ? "ru-RU" : "en-US", { day: "numeric", month: "long" }).format(
          new Date(memory.updated * 1000),
        )
      : "";
  const content = (
    <ItemContent className="min-w-0">
      <ItemTitle>
        <span className="min-w-0 break-words">{memory ? t("Память") : source.title}</span>
        {navigable && <ArrowUpRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
      </ItemTitle>
      {memory ? (
        <>
          <p className="ui-meta break-words">
            <span>{target?.note ? t("Из заметки") : t("Из вашего сообщения")}</span>
            {" · "}
            {source.kind === "memory" && Number(source.revision ?? 1) > 1 ? t("Обновлено") : t("Сохранено")} {date}
          </p>
          <ItemDescription className="line-clamp-none">
            {memory.preference ? t(preferenceLabels[memory.preference]) : memory.text}
          </ItemDescription>
        </>
      ) : (
        (url || spaceLabel) && <p className="ui-meta break-words">{url ?? spaceLabel}</p>
      )}
    </ItemContent>
  );
  if (!navigable) return <Item className="min-h-control">{content}</Item>;
  return (
    <Item asChild className="min-h-control">
      {url ? (
        <a href={url} rel="noreferrer noopener">
          {content}
        </a>
      ) : (
        <Button
          variant="ghost"
          className="h-auto justify-start whitespace-normal text-left"
          aria-label={memory ? t("Память") : source.title}
          onClick={() => open?.(source)}
        >
          {content}
        </Button>
      )}
    </Item>
  );
}
function CheckedSource({
  source,
  open,
  spaceLabel,
}: {
  source: LocalSourceReference;
  open?: Open;
  spaceLabel?: string;
}) {
  const target = useLiveSource(source);
  if (target === undefined)
    return (
      <Item className="min-h-control" aria-busy="true">
        <ItemContent>
          <ItemTitle>{source.title}</ItemTitle>
        </ItemContent>
      </Item>
    );
  if (!target || (source.kind === "memory" && !target.memory))
    return source.kind === "memory" ? (
      <LockedMemory />
    ) : (
      <Item className="min-h-control">
        <ItemContent>
          <ItemTitle className="w-full overflow-visible">
            <Lock className="size-4" aria-hidden="true" />
            {t("Источник недоступен")}
          </ItemTitle>
        </ItemContent>
      </Item>
    );
  return <SourceItem source={source} open={open} target={target} spaceLabel={spaceLabel} />;
}
function LocalCitation({ source, open }: { source: ChatCitationDTO; open?: Open }) {
  if (source.kind === "aggregate" || source.kind === "space")
    return <span className="chat-citation">{source.title}</span>;
  return (
    <Button
      type="button"
      className="chat-citation max-w-full truncate"
      data-chat-citation={source.id}
      variant="link"
      size="compact"
      onClick={() => open?.(source)}
    >
      {source.title}
    </Button>
  );
}
export function answerComponents(sources: ChatCitationDTO[], restricted: boolean, open?: Open): Components {
  return {
    a: ({ href, children }) => {
      const citation = sources.find((s) => href === "#citation-" + s.id);
      if (citation?.kind === "memory") return <MemoryAnchor source={citation} sources={sources} open={open} />;
      if (citation && citation.kind !== "web-page") return <LocalCitation source={citation} open={open} />;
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
export function ChatSourcesDialog({
  sources,
  open,
  trigger,
  spaces = [],
}: {
  spaces?: readonly { id: string; name: string }[];
  sources: ChatCitationDTO[];
  open?: Open;
  trigger?: string;
}) {
  const [query, setQuery] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const spaceLabel = (source: ChatCitationDTO) =>
    source.kind !== "web-page" && source.kind !== "memory"
      ? spaces.find((s) => s.id === source.spaceId)?.name
      : undefined;
  const visible = sources.filter((s) =>
    [s.title, spaceLabel(s), s.url].filter(Boolean).join(" ").toLocaleLowerCase().includes(query.toLocaleLowerCase()),
  );
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) setQuery("");
      }}
    >
      <DialogTrigger asChild>
        {trigger ? (
          <Button variant="link" size="compact" className="chat-citation" data-chat-citation={trigger}>
            {t("Память")}
          </Button>
        ) : (
          <Button variant="ghost">
            <BookOpen aria-hidden />
            {t("Источники")} · {sources.length}
          </Button>
        )}
      </DialogTrigger>
      <DialogContent
        aria-describedby={undefined}
        className="chat-source-dialog"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          list.current?.focus({ preventScroll: true });
          if (trigger)
            list.current?.querySelector(`[data-source="${trigger}"]`)?.scrollIntoView?.({ block: "nearest" });
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("Источники ответа")}</DialogTitle>
        </DialogHeader>
        {sources.length > 8 && (
          <Input
            aria-label={t("Найти источник")}
            placeholder={t("Название, пространство или сайт")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        )}
        <ScrollArea className="chat-source-scroll min-h-0">
          <div ref={list} role="region" tabIndex={0} aria-label={t("Список источников")}>
            <ItemGroup className="gap-0">
              {visible.map((source, index) => (
                <div key={source.id} data-source={source.id} role="listitem">
                  {index > 0 && <ItemSeparator className="my-0" />}
                  {source.kind !== "web-page" && source.kind !== "aggregate" && source.kind !== "space" ? (
                    <CheckedSource source={source} open={open} spaceLabel={spaceLabel(source)} />
                  ) : (
                    <SourceItem source={source} open={open} spaceLabel={spaceLabel(source)} />
                  )}
                </div>
              ))}
            </ItemGroup>
            {!visible.length && (
              <p className="ui-body p-3 text-muted-foreground" role="status">
                {t("Источников с таким названием нет.")}
              </p>
            )}
          </div>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}
