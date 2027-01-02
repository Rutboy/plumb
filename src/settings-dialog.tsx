import { StorageSection } from "./components/settings/storage-section";
import { DataTransferActions } from "./components/settings/data-transfer-actions";
import { CalendarSettings } from "./components/calendar-settings";
import { useMemo, useRef, useState } from "react";
import { Button } from "./components/ui/button";
import { Dialog } from "./components/ui/dialog";
import { Item, ItemActions, ItemContent, ItemTitle } from "./components/ui/item";
import { Label } from "./components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./components/ui/select";
import { AiSection } from "./components/settings/ai-section";
import { SettingsShell } from "./components/settings/settings-shell";
import { DefaultWorkspaceSetting, GeneralSectionView } from "./components/settings/general-section";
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
import { MeetingFolderSettings } from "./components/meeting-folder-settings";
import { useJournalController } from "./components/journal/shared/journal-controller";
import { folderSummary } from "./lib/client/note-folders";
import { local } from "./platform";
import type { Translate } from "./i18n";
import { readAutoDateLinksPreference, writeAutoDateLinksPreference } from "./lib/editor/editor-preferences";
import type { Settings } from "./model";

export function SettingsDialog({
  initialSection,
  settings,
  defaultWorkspaceId,
  t,
  onChange,
  onSaveDefaultWorkspace,
  transfer,
  onCleanup,
  onBackup,
  onRestore,
  onClose,
}: {
  initialSection?: "ai" | "calendar" | "speech";
  settings: Settings;
  defaultWorkspaceId: string;
  t: Translate;
  onChange(patch: Partial<Settings>): void;
  onSaveDefaultWorkspace(id: string): Promise<void>;
  transfer?: { flush(): Promise<boolean>; refresh(): Promise<void> };
  onCleanup?: typeof local.cleanupStorage;
  onBackup(preferenceDirty: boolean): void | Promise<void>;
  onRestore(preferenceDirty: boolean): void | Promise<void>;
  onClose(): void;
}) {
  const journal = useJournalController();
  const [opener] = useState(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null));
  const ws = journal.activeSpace.id;
  // The controller object is re-created on snapshot updates. Keep the loader
  // stable so a refresh cannot replace an in-progress folder selection.
  const createFolder = useRef(journal.createNoteFolder);
  createFolder.current = journal.createNoteFolder;
  const services = useMemo(
    () => ({
      async load() {
        const state = await local.snapshot(ws);
        return {
          folders: state.folders.filter((f) => f.area !== "archive" && !f.filter).map((f) => folderSummary(f, ws)),
          folderId: state.meetingFolder ?? null,
          canEdit: true,
        };
      },
      select: (_id: string | undefined, id: string | null) => local.mutate(ws, { kind: "meetingFolder", id }),
      create: (name: string, parent: null) => createFolder.current(name, parent),
    }),
    [ws],
  );
  const [autoDateLinks, setAutoDateLinks] = useState(readAutoDateLinksPreference);
  // Keep the draft and the pending operation above section navigation.
  const [preferenceDraft, setPreferenceDraft] = useState<string | null>(null);
  const [storageBusy, setStorageBusy] = useState(false);
  const [storageRevision, refreshStorage] = useState(0);
  async function runStorage<T>(operation: () => Promise<T> | T, refresh = true) {
    setStorageBusy(true);
    try {
      return await operation();
    } finally {
      if (refresh) refreshStorage((revision) => revision + 1);
      setStorageBusy(false);
    }
  }
  const [connectionPending, setConnectionPending] = useState(false);
  const [preferenceSaving, setPreferenceSaving] = useState(false);
  const [preferenceError, setPreferenceError] = useState(false);
  const [discardPreferenceOpen, setDiscardPreferenceOpen] = useState(false);
  const discardReturnFocus = useRef<HTMLElement | null>(null);
  const selectedSpaceId = preferenceDraft ?? defaultWorkspaceId;
  const preferenceDirty = selectedSpaceId !== defaultWorkspaceId;

  function selectPreferredSpace(id: string) {
    setPreferenceDraft(id === defaultWorkspaceId ? null : id);
    setPreferenceError(false);
  }

  async function savePreferredSpace() {
    if (!preferenceDirty || preferenceSaving || !selectedSpaceId) return;
    setPreferenceSaving(true);
    setPreferenceError(false);
    try {
      await onSaveDefaultWorkspace(selectedSpaceId);
      setPreferenceDraft(null);
    } catch {
      setPreferenceError(true);
    } finally {
      setPreferenceSaving(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (open || connectionPending || preferenceSaving || storageBusy || discardPreferenceOpen) return;
        if (preferenceDirty) {
          discardReturnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          setDiscardPreferenceOpen(true);
        } else onClose();
      }}
    >
      <SettingsShell
        initialSection={initialSection === "speech" ? "ai" : initialSection}
        navigationDisabled={storageBusy}
        closingDisabled={connectionPending || preferenceSaving || storageBusy}
        onCloseAutoFocus={
          initialSection
            ? (event) => {
                const target =
                  initialSection === "calendar" || initialSection === "speech"
                    ? opener
                    : document.querySelector<HTMLTextAreaElement>(".kakdela-ai-prompt-input");
                if (target?.isConnected) {
                  event.preventDefault();
                  target.focus({ preventScroll: true });
                }
              }
            : undefined
        }
      >
        {(section) => (
          <>
            {section === "general" && (
              <>
                <GeneralSectionView
                  themePreference={settings.theme}
                  setThemePreference={(theme) => onChange({ theme })}
                  autoDateLinks={autoDateLinks}
                  setAutoDateLinks={(enabled) => {
                    setAutoDateLinks(enabled);
                    writeAutoDateLinksPreference(enabled);
                  }}
                />
                <Item className="min-h-control px-0 py-3">
                  <ItemContent>
                    <ItemTitle>
                      <Label htmlFor="settings-language">{t("Language")}</Label>
                    </ItemTitle>
                  </ItemContent>
                  <Select
                    value={settings.language}
                    onValueChange={(language: Settings["language"]) => onChange({ language })}
                  >
                    <ItemActions>
                      <SelectTrigger id="settings-language">
                        <SelectValue />
                      </SelectTrigger>
                    </ItemActions>
                    <SelectContent position="popper" align="end">
                      <SelectItem value="en">
                        <span lang="en">English</span>
                      </SelectItem>
                      <SelectItem value="ru">
                        <span lang="ru">Русский</span>
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </Item>
                <DefaultWorkspaceSetting
                  spaces={journal.spaces}
                  selectedSpaceId={selectedSpaceId}
                  selectPreferredSpace={selectPreferredSpace}
                  preferenceDirty={preferenceDirty}
                  preferenceSaving={preferenceSaving}
                  preferenceError={preferenceError}
                  savePreferredSpace={savePreferredSpace}
                  t={t}
                />
              </>
            )}
            {section === "ai" && <AiSection focusSpeech={initialSection === "speech"} />}
            <MeetingFolderSettings key={ws} spaceId={ws} visible={section === "calendar"} services={services} />
            <CalendarSettings
              key={"calendar-" + ws}
              workspace={ws}
              visible={section === "calendar"}
              onPendingChange={setConnectionPending}
            />
            {section === "storage" && onCleanup && (
              <StorageSection
                language={settings.language}
                refresh={storageRevision}
                busy={storageBusy}
                onCleanup={(token) => runStorage(() => onCleanup(token), false)}
              />
            )}
            {section === "storage" && transfer && (
              <DataTransferActions
                {...transfer}
                disabled={storageBusy}
                refresh={async () => {
                  try {
                    await transfer.refresh();
                  } finally {
                    refreshStorage((revision) => revision + 1);
                  }
                }}
                language={settings.language}
                spaces={journal.spaces}
                workspace={ws}
              />
            )}
            {section === "storage" && (
              <div className="grid gap-3">
                <h3>{t("Backups")}</h3>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    disabled={preferenceSaving || storageBusy}
                    onClick={() => void runStorage(() => onBackup(preferenceDirty))}
                  >
                    {t("Create backup")}
                  </Button>
                  <Button
                    variant="outline"
                    disabled={preferenceSaving || storageBusy}
                    onClick={() => void runStorage(() => onRestore(preferenceDirty))}
                  >
                    {t("Restore backup")}
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </SettingsShell>
      <AlertDialog open={discardPreferenceOpen} onOpenChange={setDiscardPreferenceOpen}>
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            discardReturnFocus.current?.focus({ preventScroll: true });
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Close without saving?")}</AlertDialogTitle>
            <AlertDialogDescription>{t("Your default workspace selection will be lost.")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("Continue editing")}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={onClose}>
              {t("Close without saving")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Dialog>
  );
}
