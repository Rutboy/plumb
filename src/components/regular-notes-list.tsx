"use client";
import { getLanguage, editorText } from "@/i18n";
import { useNoteListSource } from "@/hooks/use-note-list-source";
import { notePathForId } from "@/lib/app-view";

import { DeleteRegularNoteButton } from "@/components/delete-regular-note-button";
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
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import type { ClientNoteFolder } from "@/lib/client/note-folders";
import { regularNoteDisplayTitle, type RegularNoteSummary } from "@/lib/client/regular-notes";
import { noteFolderIdSchema } from "@/lib/note-folder";
import {
  descendantFolderIds,
  folderDisplayPaths,
  sortedFolderChildren,
  sortedNoteChildren,
} from "@/lib/regular-note-tree";
import {
  ChevronDown,
  ChevronRight,
  Columns3,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  LoaderCircle,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { Link } from "@/navigation";
import { useRouter } from "@/navigation";
import { type DragEvent, type FormEvent, useMemo, useRef, useState } from "react";

import { NOTE_TREE_DRAG_TYPE, readDraggedTreeItem, type DraggedTreeItem } from "@/lib/client/note-tree-drag";
import { type NoteArea } from "@/lib/smart-folders";
import type { SpaceSummary } from "@/lib/space";
import { folderPath } from "@/lib/app-view";
type FolderEditor =
  | { kind: "create"; parentId: string | null; viewMode: "LIST" | "BOARD" }
  | { kind: "rename"; folder: ClientNoteFolder };
type MoveEditor =
  | { kind: "note"; id: string; currentFolderId: string | null; label: string }
  | { kind: "folder"; id: string; currentFolderId: string | null; label: string };

function folderActionError(error: unknown): string {
  const code = (error as Error & { code?: string }).code;
  if (code === "NOTE_FOLDER_NAME_CONFLICT") return editorText("Папка с таким названием уже есть на этом уровне.");
  if (code === "NOTE_FOLDER_CYCLE")
    return editorText("Нельзя переместить папку внутрь самой себя или вложенной папки.");
  if (code === "NOTE_FOLDER_NOT_FOUND") return editorText("Папка больше не существует. Обновите список.");
  return error instanceof Error && error.message ? error.message : editorText("Не удалось изменить дерево заметок.");
}

function countedNoun(count: number, forms: readonly [string, string, string]): string {
  const mod100 = count % 100;
  const mod10 = count % 10;
  const form =
    mod100 >= 11 && mod100 <= 14 ? forms[2] : mod10 === 1 ? forms[0] : mod10 >= 2 && mod10 <= 4 ? forms[1] : forms[2];
  return `${count} ${form}`;
}

export function RegularNotesList({
  notes: allNotes,
  account,
  folders: allFolders = [],
  area = "NOTES",
  state,
  selectedId,
  selectedFolderId,
  creating = false,
  createError,
  operationError,
  onCreate,
  onCreateFolder,
  onCreateBoard,
  onRenameFolder,
  onMoveFolder,
  onMoveNote,
  onDeleteFolder,
  onFolderExpandedChange,
  onRetry,
  onNavigate,
  presentation = "sidebar",
  spaces = [],
  activeSpace,
  onOpenFolder,
  onDeleteNote,
}: {
  area?: NoteArea;
  notes: RegularNoteSummary[];
  account?: import("@/navigation").LibraryScope;
  folders?: ClientNoteFolder[];
  onFolderExpandedChange?(id: string, expanded: boolean): void;
  state: "loading" | "ready" | "error" | "offline-unavailable";
  selectedId?: string;
  selectedFolderId?: string;
  creating?: boolean;
  createError?: string | null;
  operationError?: string | null;
  onCreate(folderId?: string | null): void | Promise<boolean>;
  onCreateFolder?(name: string, parentId: string | null): Promise<ClientNoteFolder>;
  onCreateBoard?(name: string, parentId: string | null): Promise<ClientNoteFolder>;
  onRenameFolder?(id: string, name: string): Promise<ClientNoteFolder>;
  onMoveFolder?(id: string, parentId: string | null, spaceId?: string): Promise<ClientNoteFolder>;
  onMoveNote?(id: string, folderId: string | null, spaceId?: string): Promise<void>;
  onDeleteFolder?(id: string, recursive: boolean): Promise<void>;
  onRetry?(): void;
  onNavigate?(): void;
  presentation?: "sidebar" | "page";
  spaces?: SpaceSummary[];
  activeSpace?: SpaceSummary;
  onOpenFolder?(folder: ClientNoteFolder): void;
  onDeleteNote?(id: string): Promise<void>;
}) {
  const router = useRouter();
  const menuTrigger = useRef<HTMLButtonElement | null>(null);
  function returnFocus(event: Event) {
    const button = menuTrigger.current;
    if (!button?.isConnected) return;
    event.preventDefault();
    requestAnimationFrame(() => button.focus({ preventScroll: true }));
  }

  const source = useNoteListSource();
  const notes = useMemo(() => allNotes.filter((n) => (n.area ?? "NOTES") === area), [allNotes, area]);
  const folders = useMemo(() => allFolders.filter((f) => (f.area ?? "NOTES") === area), [allFolders, area]);
  const readOnly = activeSpace?.role === "VIEWER";
  const canCreate = area !== "ARCHIVE" && !readOnly;
  const canCreateFolder = area === "NOTES" && !readOnly;
  const rootDestination = area === "ARCHIVE" ? "archive" : area === "TEMPLATES" ? "templates" : null;

  const empty = state === "ready" && notes.length === 0 && folders.length === 0;
  const [localExpansion, setLocalExpansion] = useState<Record<string, boolean>>({});
  function changeExpansion(id: string, expanded: boolean) {
    if (onFolderExpandedChange) onFolderExpandedChange(id, expanded);
    else setLocalExpansion((current) => ({ ...current, [id]: expanded }));
  }
  function expandMoveDestination(destination: string | null) {
    // Space roots (archive/templates) are navigation destinations, not NoteFolders.
    const folderId = noteFolderIdSchema.safeParse(destination);
    if (folderId.success) changeExpansion(folderId.data, true);
  }
  const [dragged, setDragged] = useState<DraggedTreeItem | null>(null);
  const [dropTarget, setDropTarget] = useState<string | "root" | null>(null);
  const [folderEditor, setFolderEditor] = useState<FolderEditor | null>(null);
  const [folderName, setFolderName] = useState("");
  const [moveEditor, setMoveEditor] = useState<MoveEditor | null>(null);
  const [moveDestination, setMoveDestination] = useState<string>("root");
  const [moveSpaceId, setMoveSpaceId] = useState("");
  const [deleteFolder, setDeleteFolder] = useState<ClientNoteFolder | null>(null);
  const [deleteNote, setDeleteNote] = useState<RegularNoteSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const paths = useMemo(() => folderDisplayPaths(allFolders), [allFolders]);
  const orderedFolders = useMemo(
    () =>
      [...allFolders].sort((left, right) =>
        (paths.get(left.id) ?? left.name).localeCompare(paths.get(right.id) ?? right.name, "ru", {
          sensitivity: "base",
          numeric: true,
        }),
      ),
    [allFolders, paths],
  );

  function beginFolderCreate(parentId: string | null, viewMode: "LIST" | "BOARD" = "LIST") {
    setFolderName("");
    setLocalError(null);
    setFolderEditor({ kind: "create", parentId, viewMode });
  }

  function beginFolderRename(folder: ClientNoteFolder) {
    setFolderName(folder.name);
    setLocalError(null);
    setFolderEditor({ kind: "rename", folder });
  }

  function beginMove(editor: MoveEditor) {
    if (readOnly) return;
    setMoveDestination(editor.currentFolderId ?? "root");
    setMoveSpaceId(activeSpace?.id ?? "");
    setLocalError(null);
    setMoveEditor(editor);
  }

  async function submitFolder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (readOnly || !folderEditor || !folderName.trim() || busy) return;
    setBusy(true);
    setLocalError(null);
    try {
      if (folderEditor.kind === "create") {
        const created =
          folderEditor.viewMode === "BOARD"
            ? await onCreateBoard?.(folderName, folderEditor.parentId)
            : await onCreateFolder?.(folderName, folderEditor.parentId);
        if (created && folderEditor.parentId) changeExpansion(folderEditor.parentId, true);
        if (created && folderEditor.viewMode === "BOARD") {
          if (onOpenFolder) onOpenFolder(created);
          else
            router.push(
              folderPath(
                activeSpace ?? { id: "00000000-0000-4000-8000-000000000000" as SpaceSummary["id"], isDefault: true },
                created.id,
              ),
            );
          onNavigate?.();
        }
      } else {
        await onRenameFolder?.(folderEditor.folder.id, folderName);
      }
      setFolderEditor(null);
    } catch (error) {
      setLocalError(folderActionError(error));
    } finally {
      setBusy(false);
    }
  }

  async function submitMove(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (readOnly || !moveEditor || busy) return;
    const destination =
      moveSpaceId && activeSpace && moveSpaceId !== activeSpace.id
        ? null
        : moveDestination === "root"
          ? null
          : moveDestination;
    setBusy(true);
    setLocalError(null);
    try {
      if (moveEditor.kind === "folder") await onMoveFolder?.(moveEditor.id, destination, moveSpaceId || undefined);
      else await onMoveNote?.(moveEditor.id, destination, moveSpaceId || undefined);
      expandMoveDestination(destination);
      setMoveEditor(null);
    } catch (error) {
      setLocalError(folderActionError(error));
    } finally {
      setBusy(false);
    }
  }

  async function dropInto(folderId: string | null, transfer?: DataTransfer) {
    if (readOnly) return;
    const item = transfer ? (readDraggedTreeItem(transfer) ?? dragged) : dragged;
    setDropTarget(null);
    setDragged(null);
    if (!item) return;
    setLocalError(null);
    try {
      if (item.kind === "folder") {
        if (item.id === folderId || (folderId && descendantFolderIds(folders, item.id).has(folderId))) {
          throw Object.assign(new Error("cycle"), { code: "NOTE_FOLDER_CYCLE" });
        }
        await onMoveFolder?.(item.id, folderId);
      } else {
        await onMoveNote?.(item.id, folderId);
      }
      expandMoveDestination(folderId);
    } catch (error) {
      setLocalError(folderActionError(error));
    }
  }

  const deleteImpact = useMemo(() => {
    if (!deleteFolder) return { noteCount: 0, folderCount: 0 };
    const ids = descendantFolderIds(folders, deleteFolder.id);
    return {
      noteCount: notes.filter((note) => note.folderId && ids.has(note.folderId)).length,
      folderCount: Math.max(0, ids.size - 1),
    };
  }, [deleteFolder, folders, notes]);

  async function confirmDeleteFolder() {
    if (readOnly || !deleteFolder || busy) return;
    setBusy(true);
    setLocalError(null);
    try {
      const recursive = deleteImpact.noteCount > 0 || deleteImpact.folderCount > 0;
      await onDeleteFolder?.(deleteFolder.id, recursive);
      setDeleteFolder(null);
    } catch (error) {
      setLocalError(folderActionError(error));
    } finally {
      setBusy(false);
    }
  }

  function beginDrag(event: DragEvent<HTMLElement>, item: DraggedTreeItem) {
    if (readOnly) return;
    setDragged(item);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(NOTE_TREE_DRAG_TYPE, JSON.stringify(item));
    event.dataTransfer.setData("text/plain", `${item.kind}:${item.id}`);
  }

  function renderBranch(parentId: string | null, depth: number): React.ReactNode {
    const childFolders = sortedFolderChildren(folders, parentId);
    const childNotes = sortedNoteChildren(notes, parentId);
    return (
      <>
        {childFolders.map((folder) => {
          const isExpanded =
            (onFolderExpandedChange ? folder.expanded : (localExpansion[folder.id] ?? folder.expanded)) ?? true;
          const FolderIcon = folder.viewMode === "BOARD" ? Columns3 : isExpanded ? FolderOpen : Folder;
          return (
            <div className="regular-note-tree-branch" key={folder.id}>
              <div
                className={`regular-note-tree-row regular-note-folder-row${selectedFolderId === folder.id ? " active" : ""}${dropTarget === folder.id ? " drop-target" : ""}`}
                role="treeitem"
                aria-expanded={isExpanded}
                aria-selected={selectedFolderId === folder.id}
                aria-level={depth + 1}
                draggable={!readOnly}
                style={{ "--tree-depth": Math.min(depth, 8) } as React.CSSProperties}
                onDragStart={(event) => beginDrag(event, { kind: "folder", id: folder.id })}
                onDragEnd={() => {
                  setDragged(null);
                  setDropTarget(null);
                }}
                onDragOver={(event) => {
                  if (readOnly) return;
                  if (!dragged && !event.dataTransfer.types.includes(NOTE_TREE_DRAG_TYPE)) return;
                  if (
                    folder.filter ||
                    (dragged?.kind === "folder" && descendantFolderIds(folders, dragged.id).has(folder.id))
                  ) {
                    event.stopPropagation();
                    event.dataTransfer.dropEffect = "none";
                    setDropTarget(null);
                    return;
                  }
                  event.preventDefault();
                  event.stopPropagation();
                  event.dataTransfer.dropEffect = "move";
                  setDropTarget(folder.id);
                }}
                onDragLeave={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropTarget(null);
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  void dropInto(folder.id, event.dataTransfer);
                }}
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="regular-note-folder-toggle shrink-0"
                  onClick={() => changeExpansion(folder.id, !isExpanded)}
                  aria-label={`${isExpanded ? editorText("Свернуть") : editorText("Раскрыть")} ${editorText("папку «")}${folder.name}${getLanguage() === "ru" ? "»" : "”"}`}
                >
                  {isExpanded ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
                </Button>
                <Tooltip disableHoverableContent overflowSelector="[data-tooltip-label]">
                  <TooltipTrigger asChild>
                    <Link
                      href={folderPath(
                        activeSpace ?? {
                          id: "00000000-0000-4000-8000-000000000000" as SpaceSummary["id"],
                          isDefault: true,
                        },
                        folder.id,
                      )}
                      onClick={onNavigate}
                      className="regular-note-tree-main ym-hide-content"
                      aria-current={selectedFolderId === folder.id ? "page" : undefined}
                      aria-description={
                        folder.viewMode === "BOARD" ? editorText("Открыть доску") : editorText("Открыть папку")
                      }
                    >
                      <FolderIcon className="regular-note-tree-kind-icon" aria-hidden="true" />
                      <span data-tooltip-label>{folder.name}</span>
                    </Link>
                  </TooltipTrigger>
                  <TooltipContent side="top" style={{ pointerEvents: "none" }}>
                    {paths.get(folder.id) ?? folder.name}
                  </TooltipContent>
                </Tooltip>
                {!readOnly && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="regular-note-tree-menu"
                        onPointerDownCapture={(e) => {
                          menuTrigger.current = e.currentTarget;
                        }}
                        onKeyDownCapture={(e) => {
                          menuTrigger.current = e.currentTarget;
                        }}
                        aria-label={`${editorText("Действия с папкой «")}${folder.name}${getLanguage() === "ru" ? "»" : "”"}`}
                      >
                        <MoreHorizontal aria-hidden="true" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="regular-note-tree-dropdown">
                      {canCreate && (
                        <DropdownMenuItem onSelect={() => void onCreate(folder.id)}>
                          <FileText />
                          {editorText("Новая заметка")}
                        </DropdownMenuItem>
                      )}
                      {canCreateFolder && (
                        <DropdownMenuItem onSelect={() => beginFolderCreate(folder.id)}>
                          <FolderPlus />
                          {editorText("Новая папка")}
                        </DropdownMenuItem>
                      )}
                      {canCreateFolder && onCreateBoard && (
                        <DropdownMenuItem onSelect={() => beginFolderCreate(folder.id, "BOARD")}>
                          <Columns3 />
                          {editorText("Новая доска")}
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuSeparator />
                      <DropdownMenuItem onSelect={() => beginFolderRename(folder)}>
                        <Pencil />
                        {editorText("Переименовать")}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={() =>
                          beginMove({
                            kind: "folder",
                            id: folder.id,
                            currentFolderId: folder.parentId ?? rootDestination,
                            label: folder.name,
                          })
                        }
                      >
                        {editorText("Переместить…")}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        variant="destructive"
                        onSelect={() => {
                          setLocalError(null);
                          setDeleteFolder(folder);
                        }}
                      >
                        <Trash2 />
                        {editorText("Удалить")}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
              {isExpanded && <div role="group">{renderBranch(folder.id, depth + 1)}</div>}
            </div>
          );
        })}
        {childNotes.map((note) => {
          const title = regularNoteDisplayTitle(note.title);
          return (
            <div
              key={note.id}
              className={`regular-note-tree-row regular-note-file-row${selectedId === note.id ? " active" : ""}`}
              role="treeitem"
              aria-selected={selectedId === note.id}
              aria-level={depth + 1}
              draggable={!readOnly}
              style={{ "--tree-depth": Math.min(depth, 8) } as React.CSSProperties}
              onDragStart={(event) => beginDrag(event, { kind: "note", id: note.id })}
              onDragEnd={() => {
                setDragged(null);
                setDropTarget(null);
              }}
            >
              <Tooltip disableHoverableContent overflowSelector="[data-tooltip-label]">
                <TooltipTrigger asChild>
                  <Link
                    href={notePathForId(note.id, note.spaceId ?? activeSpace?.id, source)}
                    onClick={onNavigate}
                    className="regular-note-tree-main ym-hide-content"
                    aria-current={selectedId === note.id ? "page" : undefined}
                  >
                    <span className="regular-note-tree-spacer" aria-hidden="true" />
                    <FileText className="regular-note-tree-kind-icon" aria-hidden="true" />
                    <span data-tooltip-label>{title}</span>
                  </Link>
                </TooltipTrigger>
                <TooltipContent side="top" style={{ pointerEvents: "none" }}>
                  {title}
                </TooltipContent>
              </Tooltip>
              {!readOnly && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="regular-note-tree-menu"
                      onPointerDownCapture={(e) => {
                        menuTrigger.current = e.currentTarget;
                      }}
                      onKeyDownCapture={(e) => {
                        menuTrigger.current = e.currentTarget;
                      }}
                      aria-label={`${editorText("Действия с заметкой «")}${title}${getLanguage() === "ru" ? "»" : "”"}`}
                    >
                      <MoreHorizontal aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="regular-note-tree-dropdown">
                    <DropdownMenuItem
                      onSelect={() =>
                        beginMove({
                          kind: "note",
                          id: note.id,
                          currentFolderId: note.folderId ?? rootDestination,
                          label: title,
                        })
                      }
                    >
                      {editorText("Переместить…")}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      variant="destructive"
                      disabled={!account}
                      onSelect={() => {
                        if (account) setDeleteNote(note);
                      }}
                    >
                      <Trash2 aria-hidden="true" />
                      {editorText("Удалить")}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          );
        })}
      </>
    );
  }

  const disallowedMoveFolders =
    moveEditor?.kind === "folder" ? descendantFolderIds(folders, moveEditor.id) : new Set<string>();

  const createActions = canCreate && (
    <div
      className="regular-note-create-actions"
      onClickCapture={() => {
        menuTrigger.current = null;
      }}
    >
      <Button
        type="button"
        className="regular-note-create-button"
        aria-label={editorText("Новая заметка")}
        onClick={() => void onCreate(rootDestination)}
        disabled={creating}
      >
        {creating ? (
          <LoaderCircle className="save-icon-spinning" size={16} aria-hidden="true" />
        ) : (
          <Plus size={16} aria-hidden="true" />
        )}
        <span className="regular-note-create-label">{editorText("Новая заметка")}</span>
      </Button>
      <TooltipProvider disableHoverableContent>
        {canCreateFolder && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="regular-note-create-icon"
                aria-label={editorText("Новая папка")}
                onClick={() => beginFolderCreate(null)}
              >
                <FolderPlus aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={6}>
              {editorText("Новая папка")}
            </TooltipContent>
          </Tooltip>
        )}
        {canCreateFolder && onCreateBoard && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="regular-note-create-icon"
                aria-label={editorText("Новая доска")}
                onClick={() => beginFolderCreate(null, "BOARD")}
              >
                <Columns3 aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={6}>
              {editorText("Новая доска")}
            </TooltipContent>
          </Tooltip>
        )}
      </TooltipProvider>
    </div>
  );

  return (
    <TooltipProvider>
      <section
        className={`regular-notes-navigation regular-notes-navigation-${presentation}`}
        aria-label={editorText("Обычные заметки")}
      >
        {presentation === "page" && area === "NOTES" && (
          <header className="regular-notes-page-header">
            <div>
              <h1>{editorText("Заметки")}</h1>
              <p>{editorText("Информация, которой не нужна дата.")}</p>
            </div>
            {createActions}
          </header>
        )}
        {presentation === "sidebar" && createActions}
        {createError && (
          <p className="regular-note-create-error" role="alert">
            {editorText("Не удалось создать заметку. Попробуйте ещё раз.")}
          </p>
        )}
        {(operationError || localError) && (
          <div className="sidebar-error" role="alert">
            <p>
              {localError ??
                (operationError === "FOLDER_EXPANSION_SAVE_FAILED"
                  ? editorText("Не удалось сохранить состояние папки. Повторите переключение.")
                  : editorText("Не удалось изменить дерево заметок. Обновите список и попробуйте ещё раз."))}
            </p>
            {onRetry && (
              <Button type="button" variant="link" onClick={onRetry}>
                {editorText("Обновить")}
              </Button>
            )}
          </div>
        )}
        {state === "loading" && notes.length === 0 && folders.length === 0 && (
          <p className="sidebar-state" role="status">
            {editorText("Загружаем заметки…")}
          </p>
        )}
        {state === "error" && (
          <div className="sidebar-error" role="alert">
            <p>{editorText("Не удалось загрузить заметки.")}</p>
            {onRetry && (
              <Button type="button" variant="link" onClick={onRetry}>
                {editorText("Повторить")}
              </Button>
            )}
          </div>
        )}
        {empty && presentation === "sidebar" && <p className="sidebar-state">{editorText("Список пока пуст.")}</p>}
        {empty && presentation === "page" && area === "NOTES" && (
          <div className="regular-notes-empty">
            <p>
              <strong>{editorText("Заметок пока нет.")}</strong>
            </p>
            <p>{editorText("Здесь можно хранить идеи, списки и всё, что не привязано к конкретному дню.")}</p>
          </div>
        )}
        {state !== "error" && (
          <div
            className={`regular-note-tree relative min-h-control${dropTarget === "root" ? " drop-target-root" : ""}`}
            role="tree"
            aria-label={editorText("Дерево заметок")}
            onDragOver={(event) => {
              if (!readOnly && (dragged || event.dataTransfer.types.includes(NOTE_TREE_DRAG_TYPE))) {
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                setDropTarget("root");
              }
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropTarget(null);
            }}
            onDrop={(event) => {
              event.preventDefault();
              void dropInto(rootDestination, event.dataTransfer);
            }}
          >
            {renderBranch(null, 0)}
            {(dragged || dropTarget === "root") && (
              <div className="regular-note-root-drop-hint pointer-events-none absolute inset-x-1 bottom-0 bg-background">
                {editorText("Переместить в корень")}
              </div>
            )}
          </div>
        )}

        {deleteNote && account && (
          <DeleteRegularNoteButton
            key={deleteNote.id}
            id={deleteNote.id}
            title={deleteNote.title}
            account={account}
            open
            onDelete={onDeleteNote ? () => onDeleteNote(deleteNote.id) : undefined}
            onOpenChange={(open) => {
              if (!open) setDeleteNote(null);
            }}
            onDeleted={() => {
              if (!onDeleteNote && selectedId === deleteNote.id) router.push("/notes");
            }}
          />
        )}

        <Dialog
          open={folderEditor !== null}
          onOpenChange={(open) => {
            if (!open && !busy) {
              setFolderEditor(null);
              setLocalError(null);
            }
          }}
        >
          <DialogContent aria-describedby={undefined}>
            <form onSubmit={submitFolder} className="grid gap-4">
              <DialogHeader>
                <DialogTitle>
                  {folderEditor?.kind === "rename"
                    ? editorText("Переименовать папку")
                    : folderEditor?.viewMode === "BOARD"
                      ? editorText("Новая доска")
                      : editorText("Новая папка")}
                </DialogTitle>
              </DialogHeader>
              <label className="regular-note-dialog-field">
                <span>{editorText("Название")}</span>
                <Input
                  autoFocus
                  value={folderName}
                  maxLength={200}
                  onChange={(event) => setFolderName(event.target.value)}
                  aria-invalid={Boolean(localError)}
                />
              </label>
              {localError && (
                <p className="text-sm text-destructive" role="alert">
                  {localError}
                </p>
              )}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setFolderEditor(null)} disabled={busy}>
                  {editorText("Отмена")}
                </Button>
                <Button type="submit" disabled={busy || !folderName.trim()}>
                  {busy && <LoaderCircle className="save-icon-spinning" aria-hidden="true" />}
                  {folderEditor?.kind === "rename" ? editorText("Сохранить") : editorText("Создать")}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>

        <Dialog
          open={moveEditor !== null}
          onOpenChange={(open) => {
            if (!open && !busy) {
              setMoveEditor(null);
              setLocalError(null);
            }
          }}
        >
          <DialogContent onCloseAutoFocus={returnFocus} aria-describedby={undefined}>
            <form onSubmit={submitMove} className="grid gap-4">
              <DialogHeader>
                <DialogTitle>
                  {editorText("Переместить «")}
                  {moveEditor?.label}
                  {getLanguage() === "ru" ? "»" : "”"}
                </DialogTitle>
              </DialogHeader>
              {spaces.length > 1 && (
                <div className="regular-note-dialog-field">
                  <Label htmlFor="move-space" className="text-sm font-medium">
                    {editorText("Пространство")}
                  </Label>
                  <Select
                    value={moveSpaceId}
                    onValueChange={(value) => {
                      setMoveSpaceId(value);
                      setMoveDestination("root");
                    }}
                  >
                    <SelectTrigger id="move-space" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {spaces
                        .filter((space) => space.role !== "VIEWER")
                        .map((space) => (
                          <SelectItem key={space.id} value={space.id}>
                            {space.name}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
              <div className="regular-note-dialog-field">
                <Label htmlFor="move-destination" className="text-sm font-medium">
                  {editorText("Новое расположение")}
                </Label>
                <Select value={moveDestination} onValueChange={setMoveDestination}>
                  <SelectTrigger id="move-destination" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="root">{editorText("Без папки")}</SelectItem>
                    {(!moveSpaceId || moveSpaceId === activeSpace?.id) && (
                      <>
                        <SelectItem value="archive">{editorText("Умные папки / Архив")}</SelectItem>
                        {moveEditor?.kind === "note" && (
                          <SelectItem value="templates">{editorText("Умные папки / Шаблоны")}</SelectItem>
                        )}
                        {orderedFolders.map((folder) => (
                          <SelectItem
                            key={folder.id}
                            value={folder.id}
                            disabled={!!folder.filter || disallowedMoveFolders.has(folder.id)}
                          >
                            {folder.area === "ARCHIVE" ? editorText("Архив /") : ""}
                            {paths.get(folder.id) ?? folder.name}
                          </SelectItem>
                        ))}
                      </>
                    )}
                  </SelectContent>
                </Select>
              </div>
              {localError && (
                <p className="text-sm text-destructive" role="alert">
                  {localError}
                </p>
              )}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setMoveEditor(null)} disabled={busy}>
                  {editorText("Отмена")}
                </Button>
                <Button type="submit" disabled={busy}>
                  {busy && <LoaderCircle className="save-icon-spinning" aria-hidden="true" />}
                  {editorText("Переместить")}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>

        <AlertDialog
          open={deleteFolder !== null}
          onOpenChange={(open) => {
            if (!open && !busy) {
              setDeleteFolder(null);
              setLocalError(null);
            }
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {editorText("Удалить папку «")}
                {deleteFolder?.name}
                {getLanguage() === "ru" ? "»" : "”"}?
              </AlertDialogTitle>
              <AlertDialogDescription>
                {deleteImpact.noteCount > 0 || deleteImpact.folderCount > 0
                  ? `${editorText("В папке находятся")} ${countedNoun(deleteImpact.noteCount, [editorText("заметка"), editorText("заметки"), editorText("заметок")])} ${editorText("и")} ${countedNoun(deleteImpact.folderCount, [editorText("вложенная папка"), editorText("вложенные папки"), editorText("вложенных папок")])}. ${editorText("Заметки будут перемещены в Корзину. Папки будут удалены.")}`
                  : editorText("Папка пуста и будет удалена без возможности восстановления.")}
              </AlertDialogDescription>
            </AlertDialogHeader>
            {localError && (
              <p className="text-sm text-destructive" role="alert">
                {localError}
              </p>
            )}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={busy}>{editorText("Отмена")}</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={busy}
                onClick={(event) => {
                  event.preventDefault();
                  void confirmDeleteFolder();
                }}
              >
                {busy && <LoaderCircle className="save-icon-spinning" aria-hidden="true" />}
                {editorText("Удалить")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </section>
    </TooltipProvider>
  );
}
