import { editorText as t } from "@/i18n";

import type { ComponentProps, MouseEventHandler, ReactNode, Ref } from "react";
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
