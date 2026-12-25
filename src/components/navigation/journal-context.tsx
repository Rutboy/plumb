"use client";

import { editorText } from "@/i18n";
import { ChatSidebar } from "@/components/chat/chat-session";
import { useRef, type ReactNode } from "react";
import { Sidebar } from "@/components/sidebar";
import { useJournalController } from "@/components/journal/shared/journal-controller";
import { SpaceSwitcher } from "@/components/space-switcher";
import { NavigationContextHeader, NavigationContextPanel } from "./navigation-regions";
import { useJournalNavigation, type NavigationSection } from "./journal-navigation-state";
import styles from "./navigation.module.css";
import { MeetingsContext } from "@/components/meetings/meetings-context";
export function JournalContext({
  section,
  mobile = false,
  footer,
  onHide,
}: {
  section: NavigationSection;
  mobile?: boolean;
  footer?: ReactNode;
  onHide(): void;
}) {
  const controller = useJournalController();
  const navigation = useJournalNavigation();
  const searchTrigger = useRef<HTMLButtonElement>(null);
  const changeSearch = (open: boolean) => {
    navigation.setSearchOpen(open);
    if (!open) {
      requestAnimationFrame(() => searchTrigger.current?.focus({ preventScroll: true }));
    }
  };
  const label =
    section === "chat" ? editorText("Чат") : section === "tasks" ? editorText("Задачи") : editorText("Заметки");
  const header = (
    <NavigationContextHeader
      title={label}
      spaceName={controller.activeSpace.name}
      searchRef={searchTrigger}
      mobile={mobile}
      pinned={navigation.pinned}
      spaceSwitcher={(trigger) => (
        <SpaceSwitcher
          spaces={controller.spaces}
          activeSpace={controller.activeSpace}
          onSelect={controller.selectSpace}
          onCreate={controller.createSpace}
          onUpdated={controller.updateSpace}
          onDelete={controller.deleteSpace}
          onOpenSettings={navigation.openSpaceSettings}
          trigger={trigger}
        />
      )}
      onSearch={() => {
        if (section === "tasks") navigation.setMobileSection("notes");
        changeSearch(true);
      }}
      onHide={onHide}
    />
  );
  if (section === "chat")
    return <ChatSidebar header={header} footer={footer} onCloseSearch={() => changeSearch(false)} />;
  if (section === "meetings") return <MeetingsContext mobile={mobile} footer={footer} onHide={onHide} />;
  if (section === "notes")
    return (
      <Sidebar
        presentation="context"
        className={styles.context}
        header={header}
        footer={footer}
        searchOpen={navigation.searchOpen}
        onSearchOpenChange={changeSearch}
        month={controller.month}
        onMonthChange={controller.changeMonth}
        selected={controller.view.kind === "day" ? controller.view.date : undefined}
        onSelectDay={navigation.selectDay}
        notes={controller.notes}
        notesState={controller.notesState}
        onRetry={controller.retryNotes}
        regularNotes={controller.regularNotes}
        noteFolders={controller.noteFolders}
        onFolderExpandedChange={controller.setFolderExpanded}
        regularNotesState={controller.regularNotesState}
        selectedRegularNoteId={controller.view.kind === "regular-notes" ? controller.view.noteId : undefined}
        selectedFolderId={controller.view.kind === "regular-notes" ? controller.view.folderId : undefined}
        creatingRegularNote={controller.creatingRegularNote}
        regularNoteCreateError={controller.regularNoteCreateError}
        regularNoteOperationError={controller.regularNoteOperationError}
        onCreateRegularNote={async (folderId) => {
          const created = await controller.createRegularNote(folderId);
          if (created) navigation.close();
          return created;
        }}
        onCreateNoteFolder={controller.createNoteFolder}
        onCreateBoard={controller.createBoard}
        onRenameNoteFolder={controller.renameNoteFolder}
        onMoveNoteFolder={controller.moveNoteFolder}
        onMoveRegularNote={controller.moveRegularNote}
        onDeleteNoteFolder={controller.deleteNoteFolder}
        onRetryRegularNotes={controller.retryRegularNotes}
        onNavigate={navigation.close}
        account={controller.account}
        spaces={controller.spaces}
        activeSpace={controller.activeSpace}
      />
    );
  return (
    <NavigationContextPanel header={header} footer={footer}>
      {null}
    </NavigationContextPanel>
  );
}
