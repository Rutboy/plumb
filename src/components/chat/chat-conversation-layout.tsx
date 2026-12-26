import { editorText as t } from "@/i18n";

import type { ComponentProps, MouseEventHandler, ReactNode, Ref } from "react";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller";
import { FilePlus2 } from "lucide-react";
import { Button } from "@/components/ui/button";

import styles from "./save-note.module.css";

type Props = Pick<ComponentProps<"div">, "onPointerDownCapture" | "onKeyDownCapture"> & {
  ref?: Ref<HTMLDivElement>;
  title: string;
  titleHint?: string;
  back: ReactNode;
  actions?: ReactNode;
  history: ReactNode;
  composer: ReactNode;
  children?: ReactNode;
};

// Canonical conversation regions. Data, scroll and persistence stay in controllers.
export function ChatConversationLayout({
  ref,
  title,
  titleHint,
  back,
  actions,
  history,
  composer,
  children,
  ...events
}: Props) {
  return (
    <div ref={ref} className="chat-conversation" {...events}>
      <header className="chat-header">
        <div className="chat-heading">
          {back}
          <h1 tabIndex={-1} data-chat-return-id="chat-heading" title={titleHint}>
            {title}
          </h1>
        </div>
        {actions}
      </header>
      {history}
      <div className={`chat-composer-area ${styles.composerArea}`}>{composer}</div>
      {children}
    </div>
  );
}

// Shared product history presentation. Controllers keep source-return events,
// loading and message data; the canonical scroller owns reading intent.
export function ChatConversationHistory({
  conversationId,
  returning = false,
  scrollerRef,
  viewportRef,
  viewportEvents,
  showJump,
  children,
}: {
  conversationId?: string;
  returning?: boolean;
  scrollerRef?: ComponentProps<typeof MessageScroller>["ref"];
  viewportRef?: ComponentProps<typeof MessageScrollerViewport>["ref"];
  viewportEvents?: Pick<ComponentProps<typeof MessageScrollerViewport>, "onScroll" | "onWheel" | "onTouchMove">;
  showJump: boolean;
  children: ReactNode;
}) {
  return (
    <MessageScrollerProvider
      key={conversationId}
      defaultScrollPosition={returning ? "start" : "end"}
      autoScroll={!returning}
      scrollEdgeThreshold={72}
    >
      <MessageScroller ref={scrollerRef} className="chat-scroll-frame">
        <MessageScrollerViewport
          ref={viewportRef}
          {...viewportEvents}
          className="chat-messages"
          aria-label={t("История сообщений")}
          preserveScrollOnPrepend
        >
          <MessageScrollerContent className="chat-reading-column" role="list" aria-live="off">
            {children}
          </MessageScrollerContent>
        </MessageScrollerViewport>
        {showJump && (
          <MessageScrollerButton aria-label={t("К новым сообщениям")} behavior="instant" className="chat-to-bottom" />
        )}
      </MessageScroller>
    </MessageScrollerProvider>
  );
}

export function ChatResponseStatus({ busy, complete }: { busy: boolean; complete: boolean }) {
  return (
    <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
      {busy ? t("ИИ отвечает") : complete ? t("Ответ готов.") : ""}
    </span>
  );
}

export function ChatSelectionActions({
  onCapture,
  onSave,
}: {
  onCapture(): void;
  onSave: MouseEventHandler<HTMLButtonElement>;
}) {
  return (
    <div className={styles.selectionDock}>
      <div className={styles.selectionDockColumn}>
        <div className={styles.selectedActions} role="toolbar" aria-label={t("Действия с выделением")}>
          <Button
            variant="ghost"
            data-save-action
            aria-label={t("Сохранить в заметку")}
            onPointerDown={onCapture}
            onClick={onSave}
          >
            <FilePlus2 aria-hidden="true" />
            {t("В заметку")}
          </Button>
        </div>
      </div>
    </div>
  );
}
