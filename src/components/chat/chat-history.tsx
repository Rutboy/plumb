import { editorText as t } from "@/i18n";

import { Link } from "@/navigation";
import { getLanguage } from "@/i18n";
import type { ReactElement } from "react";
import { MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { ChatConversationDTO } from "@/lib/client/ai-chat";
import type { ChatController } from "./use-chat-controller";

export function ChatConversationMenu({
  row,
  chat,
  history = false,
}: {
  row: ChatConversationDTO;
  chat: Pick<ChatController, "openRename" | "openDelete">;
  history?: boolean;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={history ? t("Действия") + " · " + (row.title || t("Новый диалог")) : t("Действия с диалогом")}
        >
          <MoreHorizontal aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuItem onSelect={() => chat.openRename(row)}>
          <Pencil aria-hidden="true" />
          {t("Переименовать")}
        </DropdownMenuItem>
        <DropdownMenuItem variant="destructive" onSelect={() => chat.openDelete(row)}>
          <Trash2 aria-hidden="true" />
          {t("Удалить диалог")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ChatHistory({
  chat,
  onOpenConversation,
  wrapConversationLink,
  activeConversationId,
}: {
  chat: Pick<
    ChatController,
    | "conversations"
    | "route"
    | "openRename"
    | "openDelete"
    | "historyLoading"
    | "historyError"
    | "cursor"
    | "loadHistory"
  >;
  onOpenConversation?: (row: ChatConversationDTO) => void;
  wrapConversationLink?(link: ReactElement, row: ChatConversationDTO): ReactElement;
  activeConversationId?: string;
}) {
  function conversationLink(row: ChatConversationDTO) {
    const link = (
      <Link
        className="chat-history-link"
        href={chat.route(row.id)}
        aria-current={row.id === activeConversationId ? "page" : undefined}
        onClick={
          onOpenConversation
            ? (event) => {
                if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                onOpenConversation(row);
              }
            : undefined
        }
      >
        <span className="chat-history-title">{row.title || t("Новый диалог")}</span>
        {Number.isFinite(Date.parse(row.updatedAt)) && (
          <time dateTime={row.updatedAt}>
            {new Intl.DateTimeFormat(getLanguage(), { day: "numeric", month: "short", year: "numeric" }).format(
              new Date(row.updatedAt),
            )}
          </time>
        )}
      </Link>
    );
    return wrapConversationLink ? (
      wrapConversationLink(link, row)
    ) : (
      <Tooltip disableHoverableContent overflowSelector=".chat-history-title">
        <TooltipTrigger asChild>{link}</TooltipTrigger>
        <TooltipContent side="top" style={{ pointerEvents: "none" }}>
          {row.title || t("Новый диалог")}
        </TooltipContent>
      </Tooltip>
    );
  }
  return (
    <section className="chat-history" aria-labelledby="chat-history-heading">
      <h2 id="chat-history-heading" className="ui-section-title">
        {t("Недавние диалоги")}
      </h2>
      <ul className="chat-history-list">
        {chat.conversations.map((row) => (
          <li key={row.id} className="chat-history-row">
            {conversationLink(row)}
            <ChatConversationMenu row={row} chat={chat} history />
          </li>
        ))}
      </ul>
      {!chat.historyLoading && !chat.historyError && !chat.conversations.length && (
        <p className="chat-history-empty">{t("Здесь появятся ваши разговоры.")}</p>
      )}
      {chat.historyLoading && (
        <div role="status" aria-label={t("Загрузка диалогов")} className="grid gap-4">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      )}
      {chat.historyError && (
        <div role="alert" className="chat-history-error">
          <p>{chat.historyError}</p>
          <Button variant="outline" onClick={() => void chat.loadHistory()}>
            {t("Повторить загрузку")}
          </Button>
        </div>
      )}
      {chat.cursor > 0 && (
        <Button variant="ghost" disabled={chat.historyLoading} onClick={() => void chat.loadHistory(chat.cursor!)}>
          {t("Ещё диалоги")}
        </Button>
      )}
    </section>
  );
}
