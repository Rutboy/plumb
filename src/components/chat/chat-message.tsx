import { ChatSentDocuments, ChatGeneratedDocuments } from "./chat-documents";
import { ChatActionFeedback } from "./actions/chat-actions";
import { FilePlus2, RotateCcw } from "lucide-react";
import { useChatSession } from "./chat-session";
import { Fragment, useMemo } from "react";
import { editorText as t, getLanguage } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Message, MessageContent, MessageFooter } from "@/components/ui/message";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { isActive, type ChatRun } from "@/lib/client/ai-chat";
import { prepareChatNoteMarkdown } from "@/lib/ai/chat/note-markdown";
import { CalendarAccessNotice } from "./calendar-access-notice";
import { ChatActivity } from "./chat-activity";
import { ChatMarkdown, CopyChatText } from "./chat-markdown";
import { ChatSourcesDialog, answerComponents, citations } from "./chat-sources";
import { failure } from "./use-chat-controller";
import styles from "./save-note.module.css";

function activity(name: string) {
  switch (name) {
    case "read_document":
      return t("Читаю документ");
    case "analyze_table":
      return t("Анализирую таблицу");
    case "transcribe_media":
      return t("Расшифровываю запись");
    case "summarize_media":
      return t("Готовлю сводку");
    case "find_meetings":
    case "get_meeting_context":
      return t("Проверяю встречи");
    case "find_tasks":
    case "get_task_context":
      return t("Проверяю задачи");
    case "search_notes":
    case "read_note_content":
      return t("Читаю записи");
    case "prepare_actions":
      return t("Готовлю изменения");
    case "review":
      return t("Сверяю ответ с источниками");
    default:
      return t("Проверяю рабочие данные");
  }
}
export function ChatMessage({
  row,
  user = false,
  selectionActive,
  onSave,
  onRetry,
  settings,
  stopping = false,
}: {
  stopping?: boolean;
  row: ChatRun;
  user?: boolean;
  selectionActive: boolean;
  onSave?: (opener: HTMLElement) => void;
  onRetry?: () => void;
  settings(section?: "speech"): void;
}) {
  const { openSource, conversationId, spaces, openCalendarSettings } = useChatSession();
  const text = user ? row.text : row.answer;
  const sources = useMemo(() => (user ? [] : citations(row)), [row, user]);
  const streaming = !user && isActive(row);
  const originalFiles = row.documents?.filter((d) => d.followup === undefined);
  const hasText = !!text.trim();
  const searching = streaming && row.status === "searching" && !stopping;
  const label = stopping ? t("Останавливаю ответ") : row.activity ? activity(row.activity) : undefined;
  const currentActivity = streaming && !searching && label ? <ChatActivity kind="typing" label={label} /> : null;
  const restricted = !user && (row.web || sources.length > 0);
  const language = getLanguage();
  // Draft keystrokes and progress in the last turn must not reparse the entire conversation.
  const content = useMemo(
    () => (
      <ChatMarkdown text={text} streaming={streaming} components={answerComponents(sources, restricted, openSource)} />
    ),
    [text, streaming, sources, restricted, language, openSource],
  );
  return (
    <article
      data-chat-answer={user ? undefined : row.answerId}
      className={"chat-message chat-message-" + (user ? "user" : "assistant")}
      aria-label={user ? t("Ваше сообщение") : t("Ответ ИИ")}
    >
      <Message align={user ? "end" : "start"}>
        <MessageContent className={user ? "gap-2" : "gap-1"}>
          {user && !!originalFiles?.length && (
            <ChatSentDocuments
              documents={originalFiles}
              conversationId={conversationId}
              openSpeechSettings={() => settings("speech")}
            />
          )}
          {searching && <ChatActivity kind="search" />}
          {hasText ? (
            user ? (
              <Bubble variant="muted" align="end" className="chat-user-bubble">
                <BubbleContent>{content}</BubbleContent>
              </Bubble>
            ) : (
              <div data-answer-text data-message-id={row.answerId}>
                {content}
              </div>
            )
          ) : (
            (currentActivity ??
            (streaming && !searching ? (
              <span className="chat-generating" role="status" aria-label={t("ИИ отвечает")}>
                <span className="chat-thinking-dot" aria-hidden />
              </span>
            ) : null))
          )}
          {hasText && currentActivity}
          {!user && row.status === "completed" && row.calendarAccessNotice && (
            <CalendarAccessNotice onSettings={openCalendarSettings} />
          )}
          {user &&
            row.followups?.map((message, i) => {
              const attached = row.documents?.filter((d) => d.followup === i);
              return (
                <Fragment key={i}>
                  {!!attached?.length && (
                    <ChatSentDocuments
                      documents={attached}
                      conversationId={conversationId}
                      openSpeechSettings={() => settings("speech")}
                    />
                  )}
                  {!!message.trim() && (
                    <Bubble variant="muted" align="end">
                      <BubbleContent>{message}</BubbleContent>
                    </Bubble>
                  )}
                </Fragment>
              );
            })}
          {!user && !!row.generated?.length && (
            <ChatGeneratedDocuments documents={row.generated} conversationId={conversationId} />
          )}
          {streaming && !searching && !currentActivity && hasText && <ChatActivity kind="typing" />}
          {!user && !streaming && row.status !== "completed" && (
            <div className="chat-message-feedback">
              <p className="chat-incomplete" role="status">
                {row.status === "stopped"
                  ? t("Генерация остановлена.")
                  : row.status === "interrupted"
                    ? t("Запрос прерван. Провайдер мог списать средства.")
                    : failure(row.error)}
                {row.uncertain &&
                  " " +
                    (row.status === "interrupted" || row.error === "TIMEOUT" || row.error === "UNAVAILABLE"
                      ? t("Проверьте ответ перед повтором.")
                      : t("Результат не подтверждён. Провайдер мог списать средства. Проверьте ответ перед повтором."))}
              </p>
              {onRetry && (
                <Button variant="ghost" size="icon" aria-label={t("Повторить генерацию")} onClick={onRetry}>
                  <RotateCcw aria-hidden />
                </Button>
              )}
              {row.error &&
                ["AUTH", "CHANGED", "CREDENTIALS", "PAYMENT_REQUIRED", "MODEL_UNAVAILABLE"].includes(row.error) && (
                  <Button variant="ghost" onClick={() => settings()}>
                    {t("Настройки ИИ")}
                  </Button>
                )}
            </div>
          )}
          {!user && row.actions?.length ? <ChatActionFeedback row={row} /> : null}
          {(hasText || sources.length > 0) && (
            <MessageFooter
              className={"chat-message-actions px-0 " + (selectionActive ? styles.hiddenActions : "")}
              inert={selectionActive}
              aria-hidden={selectionActive || undefined}
              aria-label={t("Действия с сообщением")}
            >
              {hasText && (
                <CopyChatText
                  text={restricted ? () => prepareChatNoteMarkdown(text, sources, false, true) : text}
                  label={user ? t("Копировать вопрос") : t("Копировать ответ")}
                />
              )}
              {sources.length > 0 && <ChatSourcesDialog sources={sources} open={openSource} spaces={spaces} />}
              {hasText && onSave && (
                <Button
                  variant="ghost"
                  data-save-action
                  aria-label={t("Сохранить в заметку")}
                  onClick={(event) => onSave(event.currentTarget)}
                >
                  <FilePlus2 aria-hidden />
                  {t("В заметку")}
                </Button>
              )}
            </MessageFooter>
          )}
        </MessageContent>
      </Message>
    </article>
  );
}
