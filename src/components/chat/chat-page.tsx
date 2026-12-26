import { useRef, useState, Fragment } from "react";
import { ArrowLeft } from "lucide-react";
import { editorText as t } from "@/i18n";
import { Link } from "@/navigation";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import styles from "@/components/navigation/navigation.module.css";
import { ChatComposer } from "./chat-composer";
import { ChatWebSearchBanner } from "./web-search-banner";
import { useChatSourceReturn } from "./use-chat-source-return";
import { useChatJumpFits } from "./use-chat-jump-fits";
import { MessageScrollerItem } from "@/components/ui/message-scroller";
import {
  ChatConversationHistory,
  ChatConversationLayout,
  ChatResponseStatus,
  ChatSelectionActions,
} from "./chat-conversation-layout";
import { ChatConversationMenu } from "./chat-history";
import { ChatMessage } from "./chat-message";
import { ChatSaveNoteDialog, type Snapshot } from "./chat-save-note-dialog";
import { useChatNoteSelection } from "./use-chat-note-selection";
import { useChatSession } from "./chat-session";

function ChatConversation({ id }: { id: string }) {
  const chat = useChatSession();
  const frame = useRef<HTMLDivElement>(null);
  const { viewport, returning, cancelRestore, observeScroll } = useChatSourceReturn(chat, id);
  const [saving, setSaving] = useState<Snapshot | null>(null);
  const save = useChatNoteSelection(frame, !!saving);
  const historyFrame = useRef<HTMLDivElement>(null);
  const jumpFits = useChatJumpFits(historyFrame);
  const last = chat.messages.at(-1);
  return (
    <ChatConversationLayout
      ref={frame}
      onPointerDownCapture={cancelRestore}
      onKeyDownCapture={cancelRestore}
      title={chat.heading || t("Чат")}
      titleHint={chat.heading}
      back={
        <Button asChild variant="ghost" size="icon">
          <Link href={chat.route()} aria-label={t("Назад к диалогам")}>
            <ArrowLeft aria-hidden />
          </Link>
        </Button>
      }
      actions={chat.heading && <ChatConversationMenu row={{ id, title: chat.heading, updatedAt: "" }} chat={chat} />}
      history={
        <ChatConversationHistory
          conversationId={id}
          returning={returning}
          scrollerRef={historyFrame}
          viewportRef={viewport}
          viewportEvents={{ onScroll: observeScroll, onWheel: cancelRestore, onTouchMove: cancelRestore }}
          showJump={!save.selection && jumpFits}
        >
          {chat.loading && (
            <div role="status" aria-label={t("Загрузка диалога")} className="grid gap-4">
              <Skeleton className="h-12 w-2/3 self-end" />
              <Skeleton className="h-24 w-full" />
            </div>
          )}
          {chat.before && (
            <div>
              <Button variant="ghost" disabled={chat.olderLoading} onClick={() => void chat.olderMessages()}>
                {chat.olderLoading ? t("Загружаем…") : t("Предыдущие сообщения")}
              </Button>
            </div>
          )}
          {!chat.loading && !chat.messages.length && !chat.error && (
            <p className="chat-conversation-empty">{t("Продолжите разговор — отправьте сообщение.")}</p>
          )}
          {chat.messages.map((row, index) => (
            <Fragment key={row.run}>
              {chat.messages[index - 1]?.turn !== row.turn && (
                <MessageScrollerItem
                  messageId={row.turn}
                  role="listitem"
                  className="chat-scroll-item [content-visibility:visible]"
                >
                  <ChatMessage user row={row} selectionActive={!!save.selection} settings={chat.openAISettings} />
                </MessageScrollerItem>
              )}
              <MessageScrollerItem
                messageId={row.answerId}
                role="listitem"
                className="chat-scroll-item [content-visibility:visible]"
              >
                <ChatMessage
                  row={row}
                  selectionActive={!!save.selection}
                  settings={chat.openAISettings}
                  onSave={(opener) => setSaving({ row, opener })}
                  stopping={chat.stopping && row.run === chat.active?.run}
                  onRetry={row === last && !chat.busy ? () => void chat.send(row.text, true) : undefined}
                />
              </MessageScrollerItem>
            </Fragment>
          ))}
        </ChatConversationHistory>
      }
      composer={
        <>
          {save.selection && (
            <ChatSelectionActions
              onCapture={save.capture}
              onSave={(event) => {
                const selected = save.selected.current ?? save.selection;
                const row = chat.messages.find((r) => r.answerId === selected?.messageId);
                if (row && selected) setSaving({ row, selection: selected.markdown, opener: event.currentTarget });
              }}
            />
          )}
          <div className="chat-composer-scroll">
            {last?.webBlocked && !chat.web && !chat.webDismissed && <ChatWebSearchBanner key={last.run} />}
            <ChatComposer chat={chat} />
          </div>
        </>
      }
    >
      <span className="sr-only" role="status">
        {save.selection ? t("Выделен фрагмент. Действие «Сохранить в заметку» сохранит выделение.") : ""}
      </span>
      {saving && (
        <ChatSaveNoteDialog
          snapshot={saving}
          onClose={() => {
            save.clear();
            setSaving(null);
          }}
        />
      )}
      <ChatResponseStatus busy={!!chat.active || chat.busy} complete={last?.status === "completed"} />
    </ChatConversationLayout>
  );
}

export function ChatPage() {
  const chat = useChatSession();
  return (
    <section className="chat-page ym-hide-content" aria-label={t("Чат")}>
      {chat.conversationId ? (
        <ChatConversation key={chat.conversationId} id={chat.conversationId} />
      ) : (
        <div className={styles.chatStart}>
          <ChatComposer chat={chat} />
        </div>
      )}
    </section>
  );
}
