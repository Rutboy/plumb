"use client";

import { editorText } from "@/i18n";
import { SidebarCalendar } from "@/components/sidebar-calendar";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { localDateToDateKey, type DateKey } from "@/lib/date";
import { DeleteRegularNoteButton } from "@/components/delete-regular-note-button";
import { Button } from "@/components/ui/button";
import { NoteSearch } from "@/components/note-search";
import type { NoteViewEntry } from "@/lib/client/notes-view";
import { RegularNotesList } from "@/components/regular-notes-list";
import type { RegularNoteSummary } from "@/lib/client/regular-notes";
import type { ClientNoteFolder } from "@/lib/client/note-folders";
import { SidebarSection } from "@/components/sidebar-section";
import { SmartFolderNavigation } from "@/components/smart-folder-navigation";
import { spaceRoutePrefix } from "@/lib/app-view";
import type { SpaceSummary } from "@/lib/space";

export function Sidebar({
  month,
  onMonthChange,
  selected,
  notes,
  notesState = "ready",
  onRetry,
  onNavigate,
  onSelectDay,
  account,
  regularNotes = [],
  regularNotesState = "ready",
  selectedRegularNoteId,
  selectedFolderId,
  noteFolders = [],
  creatingRegularNote = false,
  regularNoteCreateError,
  regularNoteOperationError,
  onCreateRegularNote,
  onCreateNoteFolder,
  onRenameNoteFolder,
  onMoveNoteFolder,
  onCreateBoard,
  onMoveRegularNote,
  onDeleteNoteFolder,
  onRetryRegularNotes,
  onFolderExpandedChange,
  spaces: providedSpaces = [],
  activeSpace: providedActiveSpace,
  presentation = "legacy",
  header,
  searchOpen: controlledSearchOpen,
  onSearchOpenChange,
  className = "",
  footer,
}: {
  month: Date;
  onMonthChange(date: Date): void;
  selected?: DateKey;
  notes: NoteViewEntry[];
  notesState?: "loading" | "ready" | "error" | "offline-unavailable";
  onRetry?(): void;
  onNavigate?(): void;
  onSelectDay?(date: DateKey, reselect?: boolean): boolean;
  account?: import("@/navigation").LibraryScope;
  regularNotes?: RegularNoteSummary[];
  noteFolders?: ClientNoteFolder[];
  onFolderExpandedChange?(id: string, expanded: boolean): void;
  regularNotesState?: "loading" | "ready" | "error" | "offline-unavailable";
  selectedRegularNoteId?: string;
  selectedFolderId?: string;
  creatingRegularNote?: boolean;
  regularNoteCreateError?: string | null;
  regularNoteOperationError?: string | null;
  onCreateRegularNote?(folderId?: string | null): void | Promise<boolean>;
  onCreateNoteFolder?(name: string, parentId: string | null): Promise<ClientNoteFolder>;
  onCreateBoard?(name: string, parentId: string | null): Promise<ClientNoteFolder>;
  onRenameNoteFolder?(id: string, name: string): Promise<ClientNoteFolder>;
  onMoveNoteFolder?(id: string, parentId: string | null): Promise<ClientNoteFolder>;
  onMoveRegularNote?(id: string, folderId: string | null): Promise<void>;
  onDeleteNoteFolder?(id: string, recursive: boolean): Promise<void>;
  onRetryRegularNotes?(): void;
  spaces?: SpaceSummary[];
  activeSpace: SpaceSummary;
  presentation?: "legacy" | "context";
  header?: ReactNode;
  footer?: ReactNode;
  searchOpen?: boolean;
  onSearchOpenChange?(open: boolean): void;
  className?: string;
}) {
  const activeSpace = providedActiveSpace;
  const today = new Date();
  const [deleteDate, setDeleteDate] = useState<DateKey | null>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const [localSearchOpen, setLocalSearchOpen] = useState(false);
  const searchOpen = controlledSearchOpen ?? localSearchOpen;
  const setSearchOpen = useCallback(
    (open: boolean) => {
      setLocalSearchOpen(open);
      onSearchOpenChange?.(open);
    },
    [onSearchOpenChange],
  );
  const openSearchForResults = useCallback(
    (active: boolean) => {
      if (active) setSearchOpen(true);
    },
    [setSearchOpen],
  );
  useEffect(() => {
    const showSearch = () => setSearchOpen(true);
    window.addEventListener("open-note-search", showSearch);
    return () => window.removeEventListener("open-note-search", showSearch);
  }, [setSearchOpen]);
  const routePrefix = spaceRoutePrefix(activeSpace);
  const closeSearch = useCallback(() => {
    setSearchOpen(false);
  }, [setSearchOpen]);
  function openDay(date: Date, showMonth = false) {
    const key = localDateToDateKey(date);
    if (!onSelectDay?.(key)) return;
    if (showMonth) onMonthChange(date);
    onNavigate?.();
  }
  function keepCurrentDay() {
    if (selected && onSelectDay?.(selected, true)) onNavigate?.();
  }
  return (
    <aside ref={sidebarRef} className={`sidebar ${className}`} data-search-open={searchOpen}>
      <NoteSearch
        context={presentation === "context"}
        account={account}
        open={searchOpen}
        onActiveChange={openSearchForResults}
        onClose={closeSearch}
        onNavigate={onNavigate}
        header={header}
        footer={footer}
      >
        <SidebarSection name={editorText("Журнал")} preferenceKey="kakdela:sidebar:journal-expanded">
          <SidebarCalendar
            month={month}
            onMonthChange={onMonthChange}
            selected={selected}
            notes={notes}
            routePrefix={routePrefix}
            today={today}
            canDelete={activeSpace.role !== "VIEWER"}
            onSelect={openDay}
            onReselect={keepCurrentDay}
            onToday={() => openDay(new Date(), true)}
            onNavigate={onNavigate}
            onDeleteDate={setDeleteDate}
          />
          {notesState === "error" && (
            <div className="sidebar-error" role="alert">
              <p>{editorText("Не удалось загрузить даты заметок.")}</p>
              <Button type="button" variant="link" onClick={onRetry}>
                {editorText("Повторить")}
              </Button>
            </div>
          )}
        </SidebarSection>
        {presentation === "context" && (
          <SmartFolderNavigation
            routePrefix={routePrefix}
            account={account}
            readOnly={activeSpace.role === "VIEWER"}
            onNavigate={onNavigate}
            onMoveNote={onMoveRegularNote}
            onMoveFolder={onMoveNoteFolder}
          />
        )}
        <SidebarSection name={editorText("Заметки")} preferenceKey="kakdela:sidebar:notes-expanded">
          <RegularNotesList
            account={account}
            spaces={providedSpaces}
            activeSpace={activeSpace}
            notes={regularNotes}
            folders={noteFolders}
            onFolderExpandedChange={onFolderExpandedChange}
            state={regularNotesState}
            selectedId={selectedRegularNoteId}
            selectedFolderId={selectedFolderId}
            creating={creatingRegularNote}
            createError={regularNoteCreateError}
            operationError={regularNoteOperationError}
            onCreate={(folderId) => onCreateRegularNote?.(folderId)}
            onCreateFolder={onCreateNoteFolder}
            onCreateBoard={onCreateBoard}
            onRenameFolder={onRenameNoteFolder}
            onMoveFolder={onMoveNoteFolder}
            onMoveNote={onMoveRegularNote}
            onDeleteFolder={onDeleteNoteFolder}
            onRetry={onRetryRegularNotes}
            onNavigate={onNavigate}
          />
        </SidebarSection>
      </NoteSearch>
      {deleteDate && (
        <DeleteRegularNoteButton
          date={deleteDate}
          onOpenChange={(open) => {
            if (!open) setDeleteDate(null);
          }}
          restoreFocus={() => {
            sidebarRef.current?.querySelector<HTMLButtonElement>(`[data-day="${deleteDate}"] button`)?.focus();
          }}
        />
      )}
    </aside>
  );
}
