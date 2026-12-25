import { useLayoutEffect, useRef, useState, Fragment } from "react";
import { ArrowDown, ArrowLeft } from "lucide-react";
import { editorText as t } from "@/i18n";
import { Link } from "@/navigation";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import styles from "@/components/navigation/navigation.module.css";
import { ChatComposer } from "./chat-composer";
import { ChatConversationLayout, ChatResponseStatus, ChatSelectionActions } from "./chat-conversation-layout";
import { ChatConversationMenu } from "./chat-history";
import { ChatMessage } from "./chat-message";
import { ChatSaveNoteDialog, type Snapshot } from "./chat-save-note-dialog";
import { useChatNoteSelection } from "./use-chat-note-selection";
import { useChatSession } from "./chat-session";

function ChatConversation({ id }: { id: string }) {
  const chat = useChatSession();
  const frame = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const [saving, setSaving] = useState<Snapshot | null>(null);
  const save = useChatNoteSelection(frame, !!saving);
  const [jump, setJump] = useState(false);
  const stick = useRef(true);
  const prepend = useRef<{ height: number; top: number; first: string } | null>(null);
  const last = chat.messages.at(-1);
  useLayoutEffect(() => {
    const saved = chat.returnPosition.current;
    if (!saved || saved.conversationId !== id || chat.loading || chat.olderLoading) return;
    if (!chat.messages.some((r) => r.run === saved.run) && chat.before) {
      void chat.olderMessages();
      return;
    }
    stick.current = false;
    // On the first render after navigation the controller still exposes
    // the previous page. Wait for the loaded message and its own DOM.
    const frameId = requestAnimationFrame(() => {
      const row = chat.messages.find((r) => r.run === saved.run);
      const el = viewport.current;
      if (!el || !row || chat.returnPosition.current !== saved) return;
      if (!saved.citation) {
        el.querySelector<HTMLElement>('[data-chat-answer="' + CSS.escape(row.answerId) + '"]')?.scrollIntoView({
          block: "start",
        });
        chat.returnPosition.current = null;
        return;
      }
      const opener = el.querySelector<HTMLElement>(
        '[data-message-id="' + row.answerId + '"] [data-chat-citation="' + saved.citation + '"]',
      );
      el.scrollTop = saved.top;
      opener?.focus({ preventScroll: true });
      chat.returnPosition.current = null;
    });
    return () => cancelAnimationFrame(frameId);
  }, [chat, id]);
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const saved = prepend.current;
    if (saved && saved.first !== chat.messages[0]?.run) {
      el.scrollTop = saved.top + el.scrollHeight - saved.height;
      prepend.current = null;
    } else if (stick.current && !saving && !save.selection) el.scrollTop = el.scrollHeight;
  }, [chat.messages, saving, save.selection]);
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <ChatConversationLayout
      ref={frame}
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
        <div className="chat-scroll-frame relative flex min-w-0 flex-col">
          <div
            ref={viewport}
            data-slot="message-scroller-viewport"
            className="chat-messages overflow-y-auto overscroll-contain"
            role="region"
            aria-label={t("История сообщений")}
            tabIndex={0}
            onScroll={(event) => {
              const el = event.currentTarget;
              stick.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 72;
              setJump(!stick.current);
            }}
          >
            <div className="chat-reading-column flex flex-col" role="list" aria-live="off">
              {chat.loading && (
                <div role="status" aria-label={t("Загрузка диалога")} className="grid gap-4">
                  <Skeleton className="h-12 w-2/3 self-end" />
                  <Skeleton className="h-24 w-full" />
                </div>
              )}
              {chat.before && (
                <div>
                  <Button
                    variant="ghost"
                    disabled={chat.olderLoading}
                    onClick={() => {
                      const el = viewport.current;
                      if (el)
                        prepend.current = { height: el.scrollHeight, top: el.scrollTop, first: chat.messages[0]!.run };
                      void chat.olderMessages();
                    }}
                  >
                    {chat.olderLoading ? t("Загружаем…") : t("Предыдущие сообщения")}
                  </Button>
                </div>
              )}
              {chat.messages.map((row, index) => (
                <Fragment key={row.run}>
                  {chat.messages[index - 1]?.turn !== row.turn && (
                    <div role="listitem" className="chat-scroll-item">
                      <ChatMessage user row={row} selectionActive={!!save.selection} settings={chat.openAISettings} />
                    </div>
                  )}
                  <div role="listitem" className="chat-scroll-item">
                    <ChatMessage
                      row={row}
                      selectionActive={!!save.selection}
                      settings={chat.openAISettings}
                      onSave={(opener) => setSaving({ row, opener })}
                      onRetry={row === last && !chat.busy ? () => void chat.send(row.text, true) : undefined}
                    />
                  </div>
                </Fragment>
              ))}
            </div>
          </div>
          {jump && !save.selection && (
            <Button
              aria-label={t("К новым сообщениям")}
              size="icon"
              variant="outline"
              className="chat-to-bottom absolute left-1/2 -translate-x-1/2 rounded-full bg-background"
              onClick={() => {
                const el = viewport.current;
                if (el) el.scrollTop = el.scrollHeight;
              }}
            >
              <ArrowDown aria-hidden />
            </Button>
          )}
        </div>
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
            <ChatComposer chat={chat} />
          </div>
        </>
      }
    >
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
        <ChatConversation id={chat.conversationId} />
      ) : (
        <div className={styles.chatStart}>
          <ChatComposer chat={chat} />
        </div>
      )}
    </section>
  );
}
