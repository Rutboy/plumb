import { useMemo, useState } from "react";
import { Button } from "./components/ui/button";
import { Dialog } from "./components/ui/dialog";
import { Item, ItemActions, ItemContent, ItemTitle } from "./components/ui/item";
import { Label } from "./components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./components/ui/select";
import { AiSection } from "./components/settings/ai-section";
import { SettingsShell } from "./components/settings/settings-shell";
import { GeneralSectionView } from "./components/settings/general-section";
import { MeetingFolderSettings } from "./components/meeting-folder-settings";
import { useJournalController } from "./components/journal/shared/journal-controller";
import { folderSummary } from "./lib/client/note-folders";
import { local } from "./platform";
import type { Translate } from "./i18n";
import { readAutoDateLinksPreference, writeAutoDateLinksPreference } from "./lib/editor/editor-preferences";
import type { Settings } from "./model";

export function SettingsDialog({
  initialAI,
  settings,
  t,
  onChange,
  onBackup,
  onRestore,
  onClose,
}: {
  initialAI?: boolean;
  settings: Settings;
  t: Translate;
  onChange(patch: Partial<Settings>): void;
  onBackup(): void;
  onRestore(): void;
  onClose(): void;
}) {
  const journal = useJournalController();
  const ws = journal.activeSpace.id;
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
      create: journal.createNoteFolder,
    }),
    [ws, journal.createNoteFolder],
  );
  const [autoDateLinks, setAutoDateLinks] = useState(readAutoDateLinksPreference);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SettingsShell
        initialSection={initialAI ? "ai" : undefined}
        closingDisabled={false}
        onCloseAutoFocus={
          initialAI
            ? (event) => {
                const prompt = document.querySelector<HTMLTextAreaElement>(".kakdela-ai-prompt-input");
                if (prompt) {
                  event.preventDefault();
                  prompt.focus({ preventScroll: true });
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
              </>
            )}
            {section === "ai" && <AiSection />}
            <MeetingFolderSettings spaceId={ws} visible={section === "calendar"} services={services} />
            {section === "storage" && (
              <div className="grid gap-3">
                <h3>{t("Backups")}</h3>
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" onClick={onBackup}>
                    {t("Create backup")}
                  </Button>
                  <Button variant="outline" onClick={onRestore}>
                    {t("Restore backup")}
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </SettingsShell>
    </Dialog>
  );
}
