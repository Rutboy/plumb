import { getLanguage, editorText } from "@/i18n";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { spaceNameTaken, spaceNameSchema, type SpaceSummary } from "@/lib/space";
import { useState, useRef } from "react";
export function SpaceSettingsDialog({
  space,
  spaces,
  onOpenChange,
  onUpdated,
  onDeleted,
}: {
  space: SpaceSummary;
  spaces: SpaceSummary[];
  onOpenChange(open: boolean): void;
  onUpdated(space: SpaceSummary): Promise<void> | void;
  onDeleted(id: string): Promise<void>;
}) {
  const [name, setName] = useState(space.name);
  const nameRef = useRef<HTMLInputElement>(null);
  const [submittedError, setNameError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState("");
  const isDirty = name.trim() !== space.name;
  const duplicate = editorText("Пространство с таким названием уже существует.");
  const nameError = submittedError ?? (isDirty && spaceNameTaken(spaces, name, space.id) ? duplicate : null);
  async function submit(remove: boolean) {
    if (busy || (!remove && (nameError || !isDirty))) return;
    const parsed = spaceNameSchema.safeParse(name);
    if (!remove && !parsed.success) {
      setNameError(parsed.error.issues[0]?.message ?? editorText("Введите название пространства"));
      nameRef.current?.focus();
      return;
    }
    setBusy(true);
    setError("");
    try {
      if (remove) await onDeleted(space.id);
      else await onUpdated({ ...space, name: name.trim() });
      onOpenChange(false);
    } catch (e) {
      if (!remove && (e as { code?: string })?.code === "SPACE_NAME_CONFLICT") {
        setNameError(duplicate);
        nameRef.current?.focus();
        return;
      }
      setError(
        e === "not_empty"
          ? editorText("Удалить можно только полностью пустое пространство.")
          : editorText("Не удалось выполнить действие. Попробуйте ещё раз."),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open && !busy) {
            if (isDirty) setConfirmDiscard(true);
            else onOpenChange(false);
          }
        }}
      >
        <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
          <DialogHeader className="shrink-0 border-b px-4 py-4 sm:px-6">
            <DialogTitle>{editorText("Настройки пространства")}</DialogTitle>
            <DialogDescription className="truncate">{space.name}</DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void submit(false);
            }}
          >
            <div className="space-y-4 p-6">
              <div className="space-y-2">
                <Label htmlFor="space-settings-name">{editorText("Название")}</Label>
                <Input
                  ref={nameRef}
                  id="space-settings-name"
                  readOnly={busy}
                  value={name}
                  maxLength={100}
                  aria-invalid={Boolean(nameError)}
                  aria-describedby={nameError ? "space-name-error" : undefined}
                  onChange={(event) => {
                    setName(event.target.value);
                    setNameError(null);
                  }}
                />
                {nameError && (
                  <p id="space-name-error" className="text-sm text-destructive" role="alert">
                    {nameError}
                  </p>
                )}
              </div>
              {!space.isSystem && (
                <div className="border-t pt-4">
                  <Button
                    type="button"
                    variant="ghost"
                    className="text-destructive"
                    disabled={busy}
                    onClick={() => {
                      setError("");
                      setDeleting(true);
                    }}
                  >
                    {editorText("Удалить пространство")}
                  </Button>
                </div>
              )}
              {error && !deleting && <p role="alert">{error}</p>}
            </div>
            <DialogFooter className="border-t p-4">
              <Button type="submit" disabled={!isDirty || busy || Boolean(nameError)}>
                {editorText("Сохранить")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <AlertDialog open={confirmDiscard} onOpenChange={(open) => setConfirmDiscard(open)}>
        <AlertDialogContent className="max-w-sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{editorText("Закрыть без сохранения?")}</AlertDialogTitle>
            <AlertDialogDescription>{editorText("Изменения не сохранятся.")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="max-sm:flex-row max-sm:flex-nowrap max-sm:justify-end max-sm:[&>*]:w-auto max-sm:[&>*]:whitespace-nowrap">
            <AlertDialogCancel>{editorText("Остаться")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setConfirmDiscard(false);
                onOpenChange(false);
              }}
            >
              {editorText("Закрыть")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog
        open={deleting}
        onOpenChange={(open) => {
          if (!busy) setDeleting(open);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {editorText("Удалить пространство «")}
              {space.name}
              {getLanguage() === "ru" ? "»" : "”"}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {editorText("Удалить можно только полностью пустое пространство. Это действие нельзя отменить.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {error && <p role="alert">{error}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{editorText("Отмена")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={busy}
              onClick={(e) => {
                e.preventDefault();
                void submit(true);
              }}
            >
              {editorText("Удалить")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
