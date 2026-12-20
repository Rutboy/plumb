import { LoaderCircle } from "lucide-react";
import { useRef, useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "./components/ui/alert-dialog";
import { localizedError, type Translate } from "./i18n";

export function NoteDeleteConfirmation({
  title,
  t,
  confirm,
  close,
  restoreFocus,
}: {
  title: string;
  t: Translate;
  confirm(): Promise<boolean>;
  close(): void;
  restoreFocus(): void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const pending = useRef(false);
  const cancel = useRef<HTMLButtonElement>(null);

  async function submit() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(undefined);
    try {
      if (await confirm()) close();
      else setError(t("Could not delete note"));
    } catch (cause) {
      setError(localizedError(cause, t));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !pending.current) close();
      }}
    >
      <AlertDialogContent
        aria-busy={busy}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          cancel.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
        onEscapeKeyDown={(event) => {
          if (pending.current) event.preventDefault();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{t("Delete note?")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("“{title}” will be moved to Trash.").replace("{title}", () => title)}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel ref={cancel} disabled={busy}>
            {t("Cancel")}
          </AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={busy}
            onClick={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            {busy && <LoaderCircle aria-hidden className="animate-spin" />}
            {t("Delete")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
