"use client";
import { editorText } from "@/i18n";
import { useNoteListSource } from "@/hooks/use-note-list-source";

import { useRef, useState } from "react";
import { Link } from "@/navigation";
import { FileText, LoaderCircle, Plus, RotateCcw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
} from "@/components/ui/alert-dialog";
import { RegularNotesList } from "@/components/regular-notes-list";
import { useJournalController } from "@/components/journal/shared/journal-controller";
import { appViewFromPathname, notePathForId } from "@/lib/app-view";
import { SMART_FOLDERS, type SmartFolder } from "@/lib/smart-folders";
import { regularNoteDisplayTitle } from "@/lib/client/regular-notes";
import { dayPath, regularNotePath } from "@/lib/app-view";
import styles from "./smart-folder-page.module.css";

type Item = { id: string; kind: string; href?: string; originalId: string; title: string };
export function SmartFolderPage({ folder }: { folder: SmartFolder }) {
  const controller = useJournalController();
  const source = useNoteListSource();
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<Item | null>(null);
  const [permanent, setPermanent] = useState<Item | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const meta = SMART_FOLDERS.find((f) => f.id === folder)!;
  const isTree = folder === "archive" || folder === "templates";
  const canEdit = true;
  const items: Item[] = controller.data.notes
    .filter((n) => (folder === "trash" ? !!n.deletedAt : !n.deletedAt))
    .sort((a, b) => (b.deletedAt ?? b.updatedAt).localeCompare(a.deletedAt ?? a.updatedAt))
    .slice(0, folder === "recent" ? 100 : undefined)
    .map((n) => ({
      id: n.id,
      kind: n.day ? "journal" : "regular",
      originalId: n.day ?? n.id,
      title: n.day ?? n.title,
      href: n.deletedAt
        ? undefined
        : n.day
          ? dayPath(controller.activeSpace, n.day)
          : regularNotePath(controller.activeSpace, n.id),
    }));
  async function mutate(item: Item, mode: "restore" | "replace" | "append" | "delete") {
    if (!canEdit) return;
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      if (!(await controller.restoreItem(item.id, mode))) {
        setConflict(item);
        return;
      }
      setConflict(null);
      setPermanent(null);
      controller.retryNotes();
      controller.retryRegularNotes();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : editorText("Не удалось выполнить действие."));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  const space = folder === "archive" ? "ARCHIVE" : "TEMPLATES";
  const emptyTree =
    controller.regularNotesState === "ready" &&
    !controller.regularNotes.some((n) => n.area === space) &&
    !controller.noteFolders.some((f) => f.area === space);
  return (
    <section className="regular-notes-page flex flex-col gap-5" aria-label={meta.title}>
      <header className="regular-notes-page-header">
        <h1>{meta.title}</h1>
        {folder === "templates" && controller.activeSpace.role !== "VIEWER" && (
          <Button
            className="regular-note-create-button"
            disabled={controller.creatingRegularNote}
            onClick={() => void controller.createRegularNote("templates")}
          >
            {controller.creatingRegularNote ? (
              <LoaderCircle className="save-icon-spinning size-4" aria-hidden="true" />
            ) : (
              <Plus className="size-4" aria-hidden="true" />
            )}
            <span>{editorText("Новая заметка")}</span>
          </Button>
        )}
      </header>
      {isTree ? (
        <>
          {emptyTree && <p className="sidebar-state">{meta.empty}</p>}
          <RegularNotesList
            area={space}
            presentation="page"
            account={controller.account}
            spaces={controller.spaces}
            activeSpace={controller.activeSpace}
            notes={controller.regularNotes}
            folders={controller.noteFolders}
            state={controller.regularNotesState}
            onFolderExpandedChange={controller.setFolderExpanded}
            creating={controller.creatingRegularNote}
            createError={controller.regularNoteCreateError}
            operationError={controller.regularNoteOperationError}
            onCreate={controller.createRegularNote}
            onMoveNote={controller.moveRegularNote}
            onMoveFolder={controller.moveNoteFolder}
            onRenameFolder={controller.renameNoteFolder}
            onDeleteFolder={controller.deleteNoteFolder}
            onRetry={controller.retryRegularNotes}
          />
        </>
      ) : (
        <>
          {!items.length && <p className="sidebar-state">{meta.empty}</p>}
          <ul className="space-y-1">
            {items.map((item) => (
              <li
                key={`${item.kind}:${item.id}`}
                className="flex min-h-control items-center gap-2 rounded-md text-sm hover:bg-[var(--surface-hover)]"
              >
                {item.href ? (
                  <Link
                    href={
                      item.kind === "regular" && appViewFromPathname(item.href.split("?")[0]!)?.kind === "regular-notes"
                        ? notePathForId(item.id, controller.activeSpace.id, source)
                        : item.href
                    }
                    className={`flex min-h-control min-w-0 flex-1 items-center gap-2 rounded-md px-3 text-[var(--text-secondary)] focus-visible:focus-indicator ${styles.action}`}
                  >
                    <FileText className="size-4 shrink-0 text-[var(--text-tertiary)]" aria-hidden="true" />
                    <span className="truncate">{regularNoteDisplayTitle(item.title ?? "")}</span>
                  </Link>
                ) : (
                  <>
                    <span className="min-w-0 flex-1 px-3">
                      <span className="block truncate">
                        {item.kind === "journal" ? item.originalId : regularNoteDisplayTitle(item.title ?? "")}
                      </span>
                    </span>
                    {canEdit && (
                      <>
                        <Button
                          variant="ghost"
                          className={styles.action}
                          disabled={busy}
                          onClick={() => void mutate(item, "restore")}
                        >
                          <RotateCcw className="size-4" aria-hidden="true" />
                          {editorText("Восстановить")}
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className={styles.action}
                          aria-label={editorText("Удалить окончательно")}
                          disabled={busy}
                          onClick={() => {
                            setError(null);
                            setPermanent(item);
                          }}
                        >
                          <Trash2 className="size-4" aria-hidden="true" />
                        </Button>
                      </>
                    )}
                  </>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <AlertDialog
        open={conflict !== null && canEdit}
        onOpenChange={(open) => {
          if (!open && !busy) setConflict(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{editorText("На эту дату уже есть заметка")}</AlertDialogTitle>
            <AlertDialogDescription>
              {editorText("Можно заменить её содержимое или добавить восстановленный текст в конец.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{editorText("Отмена")}</AlertDialogCancel>
            <Button variant="outline" disabled={busy} onClick={() => conflict && void mutate(conflict, "replace")}>
              {editorText("Заменить существующую")}
            </Button>
            <Button disabled={busy} onClick={() => conflict && void mutate(conflict, "append")}>
              {editorText("Добавить текст в конец")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog
        open={permanent !== null && canEdit}
        onOpenChange={(open) => {
          if (!open && !busy) setPermanent(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{editorText("Удалить окончательно?")}</AlertDialogTitle>
            <AlertDialogDescription>
              {editorText("Восстановить эту заметку больше не получится.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{editorText("Отмена")}</AlertDialogCancel>
            <Button variant="destructive" disabled={busy} onClick={() => permanent && void mutate(permanent, "delete")}>
              {editorText("Удалить окончательно")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
