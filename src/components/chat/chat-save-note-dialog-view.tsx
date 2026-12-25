import { editorText as t } from "@/i18n";

import { useCallback, useEffect, useRef, type FormEvent } from "react";
import { LoaderCircle } from "lucide-react";
import { getEditorViewportSnapshot, subscribeEditorViewport } from "@/components/editor-visual-viewport";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { ChatNoteDestinationFields, type ChatNoteDestinationFieldsProps } from "./chat-note-destination-fields";
import styles from "./save-note.module.css";

export type ChatSaveNoteDialogViewProps = ChatNoteDestinationFieldsProps & {
  snapshot: { selection?: string; complete: boolean };
  mode: string;
  markdown: string;
  writable: boolean;
  error: string | null;
  prior: boolean;
  onModeChange(value: string): void;
  onSubmit(event: FormEvent): void;
  isPending(): boolean;
  onClose(): void;
  onReturnFocus(): void;
};

// The product save form, shared with controlled presentations. No API or storage IO.
export function ChatSaveNoteDialogView({
  snapshot,
  mode,
  markdown,
  writable,
  error,
  prior,
  onModeChange,
  onSubmit,
  isPending,
  onClose,
  onReturnFocus,
  ...fields
}: ChatSaveNoteDialogViewProps) {
  const { pending, title, validFolder } = fields;
  const summary = useRef<HTMLDivElement>(null),
    viewportCleanup = useRef<(() => void) | null>(null);
  const dialogFrame = useCallback((target: HTMLDivElement | null) => {
    viewportCleanup.current?.();
    viewportCleanup.current = null;
    if (!target) return;
    const align = (snapshot: ReturnType<typeof getEditorViewportSnapshot>) => {
      target.style.top = `${snapshot.offsetTop + snapshot.height / 2}px`;
      target.style.left = `${snapshot.offsetLeft + snapshot.width / 2}px`;
      target.style.width = `calc(${snapshot.width}px - 32px)`;
      target.style.maxHeight = `calc(${snapshot.height}px - 32px - env(safe-area-inset-top) - env(safe-area-inset-bottom))`;
    };
    align(getEditorViewportSnapshot(window));
    viewportCleanup.current = subscribeEditorViewport(window, align);
  }, []);
  useEffect(() => () => viewportCleanup.current?.(), []);
  return (
    <Dialog
      open
      onOpenChange={(value) => {
        if (!value && !isPending()) onClose();
      }}
    >
      <DialogContent
        ref={dialogFrame}
        className={styles.dialog}
        closeDisabled={pending}
        aria-describedby={snapshot.selection || !snapshot.complete ? "save-note-kind" : undefined}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          summary.current?.focus({ preventScroll: true });
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onReturnFocus();
        }}
        onEscapeKeyDown={(event) => {
          if (isPending()) event.preventDefault();
        }}
        onPointerDownOutside={(event) => {
          if (isPending()) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("Сохранить в заметку")}</DialogTitle>
        </DialogHeader>
        <form onSubmit={onSubmit} className={styles.form}>
          <div className={styles.fields}>
            <div
              ref={summary}
              tabIndex={-1}
              className={`grid gap-2 outline-none ${!snapshot.selection && snapshot.complete ? "sr-only" : ""}`}
              id="save-note-kind"
            >
              {snapshot.selection ? (
                <>
                  <RadioGroup
                    aria-label={t("Сохраняемое содержимое")}
                    value={mode}
                    onValueChange={onModeChange}
                    disabled={pending}
                    className="flex flex-wrap gap-4"
                  >
                    <Label className="flex min-h-control cursor-pointer items-center gap-2">
                      <RadioGroupItem value="fragment" />
                      {t("Выделенный фрагмент")}
                    </Label>
                    <Label className="flex min-h-control cursor-pointer items-center gap-2">
                      <RadioGroupItem value="answer" />
                      {snapshot.complete ? t("Весь ответ") : t("Видимая часть")}
                    </Label>
                  </RadioGroup>
                  {!snapshot.complete && <p className="ui-meta text-muted-foreground">{t("Ответ не завершён")}</p>}
                </>
              ) : snapshot.complete ? (
                <span>{t("Создание заметки из ответа")}</span>
              ) : (
                <p className="ui-label">
                  {t("Видимая часть")}
                  <span className="font-normal text-muted-foreground">{t(" · ответ не завершён")}</span>
                </p>
              )}
            </div>
            <ChatNoteDestinationFields {...fields} />
            {error && (
              <p role="alert" className="ui-body text-destructive">
                {error}
              </p>
            )}
          </div>
          <DialogFooter className={styles.footer}>
            <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
              {t("Отмена")}
            </Button>
            <Button type="submit" disabled={pending || !writable || !title.trim() || !markdown.trim() || !validFolder}>
              {pending && (
                <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              )}
              {pending ? t("Создаём…") : error || prior ? t("Повторить создание") : t("Создать заметку")}
            </Button>
          </DialogFooter>
          <span className="sr-only" role="status">
            {pending ? t("Создаём заметку") : ""}
          </span>
        </form>
      </DialogContent>
    </Dialog>
  );
}
