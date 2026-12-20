import { NoteDeleteConfirmation } from "@/note-delete-confirmation";
import { useJournalController } from "@/components/journal/shared/journal-controller";
import { tFor } from "@/i18n";
export function DeleteRegularNoteButton({
  id,
  date,
  onDelete,
  onDeleted,
  onOpenChange,
  restoreFocus,
}: {
  id?: string;
  date?: string;
  title?: string;
  open?: boolean;
  account?: import("@/navigation").LibraryScope;
  onDelete?(): Promise<void>;
  onDeleted?(): void;
  onOpenChange(open: boolean): void;
  restoreFocus?(): void;
}) {
  const c = useJournalController();
  const t = tFor(c.language);
  const note = c.data.notes.find((n) => !n.deletedAt && (date ? n.day === date : n.id === id));
  return (
    <NoteDeleteConfirmation
      title={date || note?.title || t("Untitled")}
      t={t}
      close={() => onOpenChange(false)}
      restoreFocus={restoreFocus ?? (() => document.querySelector<HTMLElement>('[aria-current="page"]')?.focus())}
      confirm={async () => {
        if (!note) return false;
        if (onDelete) await onDelete();
        else if (!(await c.trash(note))) return false;
        onDeleted?.();
        return true;
      }}
    />
  );
}
