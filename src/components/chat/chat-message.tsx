import { FilePlus2, RotateCcw } from "lucide-react";
import { useMemo } from "react";
import { editorText as t, getLanguage } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Message, MessageContent, MessageFooter } from "@/components/ui/message";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { isActive, type ChatRun } from "@/lib/client/ai-chat";
import { prepareChatNoteMarkdown } from "@/lib/ai/chat/note-markdown";
import { ChatActivity } from "./chat-activity";
import { ChatMarkdown, CopyChatText } from "./chat-markdown";
import { ChatSourcesDialog, answerComponents, citations } from "./chat-sources";
import { failure } from "./use-chat-controller";
import styles from "./save-note.module.css";

export function ChatMessage({
  row,
  user = false,
  selectionActive,
  onSave,
  onRetry,
  settings,
}: {
  row: ChatRun;
  user?: boolean;
  selectionActive: boolean;
  onSave?: (opener: HTMLElement) => void;
  onRetry?: () => void;
  settings(): void;
}) {
  const text = user ? row.text : row.answer;
  const sources = useMemo(() => (user ? [] : citations(row)), [row, user]);
  const streaming = !user && isActive(row);
  const hasText = !!text.trim();
  const restricted = !user && (row.web || sources.length > 0);
  const language = getLanguage();
  // Draft keystrokes and progress in the last turn must not reparse the entire conversation.
  const content = useMemo(
    () => <ChatMarkdown text={text} streaming={streaming} components={answerComponents(sources, restricted)} />,
    [text, streaming, sources, restricted, language],
  );
  return (
    <article
      className={"chat-message chat-message-" + (user ? "user" : "assistant")}
      aria-label={user ? t("Ваше сообщение") : t("Ответ ИИ")}
    >
      <Message align={user ? "end" : "start"}>
        <MessageContent className={user ? "gap-2" : "gap-1"}>
          {streaming && row.status === "searching" ? (
            <ChatActivity kind="search" />
          ) : hasText ? (
            user ? (
              <Bubble variant="muted" align="end" className="chat-user-bubble">
                <BubbleContent>{content}</BubbleContent>
              </Bubble>
            ) : (
              <div data-answer-text data-message-id={row.answerId}>
                {content}
              </div>
            )
          ) : streaming ? (
            <span className="chat-generating" role="status" aria-label={t("ИИ отвечает")}>
              <span className="chat-thinking-dot" aria-hidden />
            </span>
          ) : null}
          {streaming && hasText && <ChatActivity kind="typing" />}
          {!user && !streaming && row.status !== "completed" && (
            <div className="chat-message-feedback">
              <p className="chat-incomplete" role="status">
                {row.status === "stopped"
                  ? t("Генерация остановлена.")
                  : row.status === "interrupted"
                    ? t("Запрос прерван. Провайдер мог списать средства.")
                    : failure(row.error)}
              </p>
              {onRetry && (
                <Button variant="ghost" size="icon" aria-label={t("Повторить генерацию")} onClick={onRetry}>
                  <RotateCcw aria-hidden />
                </Button>
              )}
              {row.error &&
                ["AUTH", "CHANGED", "CREDENTIALS", "PAYMENT_REQUIRED", "MODEL_UNAVAILABLE"].includes(row.error) && (
                  <Button variant="ghost" onClick={settings}>
                    {t("Настройки ИИ")}
                  </Button>
                )}
            </div>
          )}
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
              {sources.length > 0 && <ChatSourcesDialog sources={sources} />}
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
