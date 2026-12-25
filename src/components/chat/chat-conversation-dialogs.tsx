import { editorText as t } from "@/i18n";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogCancel,
} from "@/components/ui/alert-dialog";
import type { ChatController } from "./use-chat-controller";

type DialogController = Pick<
  ChatController,
  | "editing"
  | "deleting"
  | "mutationPending"
  | "mutationError"
  | "title"
  | "setTitle"
  | "setEditing"
  | "setDeleting"
  | "saveTitle"
  | "remove"
>;

// Canonical rename/delete presentation. Callers own all mutations.
export function ChatConversationDialogs({ chat }: { chat: DialogController }) {
  return (
    <>
      <Dialog
        open={Boolean(chat.editing)}
        onOpenChange={(open) => {
          if (!open && !chat.mutationPending) chat.setEditing(null);
        }}
      >
        <DialogContent closeDisabled={chat.mutationPending}>
          <DialogHeader>
            <DialogTitle>{t("Название диалога")}</DialogTitle>
            <DialogDescription className="sr-only">{t("До 200 символов.")}</DialogDescription>
          </DialogHeader>
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void chat.saveTitle();
            }}
          >
            <label className="grid gap-2">
              {t("Название")}
              <Input
                value={chat.title}
                maxLength={200}
                onChange={(event) => chat.setTitle(event.target.value)}
                autoFocus
              />
            </label>
            {chat.mutationError && (
              <p role="alert" className="text-destructive">
                {chat.mutationError}
              </p>
            )}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={chat.mutationPending}
                onClick={() => chat.setEditing(null)}
              >
                {t("Отмена")}
              </Button>
              <Button disabled={!chat.title.trim() || chat.mutationPending}>{t("Сохранить")}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <AlertDialog
        open={Boolean(chat.deleting)}
        onOpenChange={(open) => {
          if (!open && !chat.mutationPending) chat.setDeleting(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Удалить диалог?")}</AlertDialogTitle>
            <AlertDialogDescription>
              «{chat.deleting?.title || t("Новый диалог")}»{" "}
              {t("и вся его переписка будут удалены без возможности восстановления. Активная генерация остановится.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {chat.mutationError && (
            <p role="alert" className="text-destructive">
              {chat.mutationError}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={chat.mutationPending}>{t("Отмена")}</AlertDialogCancel>
            <Button variant="destructive" disabled={chat.mutationPending} onClick={() => void chat.remove()}>
              {chat.mutationPending ? t("Удаляем…") : t("Удалить диалог")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
