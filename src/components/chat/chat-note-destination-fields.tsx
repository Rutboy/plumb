import { editorText as t } from "@/i18n";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { canWriteSpaceContent, type SpaceSummary } from "@/lib/space";
import { FolderPicker, MiddleName } from "./save-note-controls";
import styles from "./save-note.module.css";

export type ChatNoteDestinationFieldsProps = {
  title: string;
  spaceId: string;
  folderId: string;
  spaces: SpaceSummary[];
  folders: { id: string; path: string }[];
  folderState: "loading" | "ready" | "error";
  validFolder: boolean;
  pending: boolean;
  navigationSpace?: Pick<SpaceSummary, "name">;
  idPrefix?: string;
  spaceLocked?: boolean;
  onTitleChange(value: string): void;
  onSpaceChange(value: string): void;
  onFolderChange(value: string): void;
  onReloadFolders(): void;
};

// Canonical destination fields. Loading, permissions and mutations stay with callers.
export function ChatNoteDestinationFields({
  title,
  spaceId,
  folderId,
  spaces,
  folders,
  folderState,
  validFolder,
  pending,
  spaceLocked = false,
  idPrefix = "save-note",
  onTitleChange,
  onSpaceChange,
  onFolderChange,
  onReloadFolders,
}: ChatNoteDestinationFieldsProps) {
  const space = spaces.find((s) => s.id === spaceId);
  return (
    <>
      <div className="grid gap-2">
        <Label htmlFor={`${idPrefix}-title`}>{t("Название заметки")}</Label>
        <Input
          id={`${idPrefix}-title`}
          value={title}
          maxLength={200}
          disabled={pending}
          onChange={(event) => onTitleChange(event.target.value)}
        />
      </div>
      <div className="grid gap-2">
        <Label htmlFor={`${idPrefix}-space`}>{t("Пространство")}</Label>
        <Select
          value={spaceId}
          disabled={pending || spaceLocked || !spaces.some((s) => canWriteSpaceContent(s.role))}
          onValueChange={onSpaceChange}
        >
          <SelectTrigger
            id={`${idPrefix}-space`}
            className="w-full"
            aria-label={space ? t("Пространство") + " · " + space.name : t("Пространство")}
          >
            <SelectValue placeholder={t("Выберите пространство")} className="min-w-0 flex-1 overflow-hidden">
              {space && <MiddleName value={space.name} />}
            </SelectValue>
          </SelectTrigger>
          <SelectContent position="popper" className={styles.menu}>
            {spaces.map((s) => (
              <SelectItem key={s.id} value={s.id} disabled={!canWriteSpaceContent(s.role)}>
                <span className="whitespace-normal break-words">
                  {s.name}
                  {!canWriteSpaceContent(s.role) ? t(" · только просмотр") : ""}
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="grid gap-2">
        <Label htmlFor={`${idPrefix}-folder`}>{t("Папка")}</Label>
        <FolderPicker
          id={`${idPrefix}-folder`}
          value={folderId}
          folders={folders}
          disabled={pending || !spaceId || folderState !== "ready" || (!folders.length && folderId === "root")}
          onChange={onFolderChange}
        />
        {spaceId &&
          (folderState === "loading" ? (
            <p role="status" className="ui-meta text-muted-foreground">
              {t("Загружаем папки…")}
            </p>
          ) : folderState === "error" ? (
            <div>
              <p role="alert" className="ui-meta text-destructive">
                {t("Не удалось загрузить папки.")}
              </p>
              <Button type="button" variant="ghost" onClick={onReloadFolders}>
                {t("Повторить")}
              </Button>
            </div>
          ) : (
            !folders.length && (
              <p className="ui-meta text-muted-foreground">{t("В этом пространстве пока нет папок.")}</p>
            )
          ))}
      </div>
      {folderState === "ready" && !validFolder && (
        <p role="alert" className="ui-meta text-destructive">
          {t("Папка недоступна. Выберите актуальное расположение.")}
        </p>
      )}
    </>
  );
}
