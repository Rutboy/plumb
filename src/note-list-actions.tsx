import { LoaderCircle, MoreHorizontal, Trash2 } from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";
import { Button } from "./components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./components/ui/select";
import { localizedError, type Translate } from "./i18n";
import { localWikiTargets } from "./lib/editor/wiki-note-targets";
import type { Folder, Note } from "./model";

export function NoteListActions({
  note,
  title,
  folders,
  t,
  onMove,
  onDelete,
}: {
  note: Note;
  title: string;
  folders: Folder[];
  t: Translate;
  onMove(destination: string): Promise<boolean>;
  onDelete(): Promise<boolean>;
}) {
  const [action, setAction] = useState<"move" | "delete">();
  const [destination, setDestination] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const trigger = useRef<HTMLButtonElement>(null);
  const locationId = useId();
  const move = action === "move";
  const folderPaths = move ? localWikiTargets([], folders) : undefined;

  function begin(next: "move" | "delete") {
    setError(undefined);
    setDestination(note.folderId ?? note.area);
    setAction(next);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      if (await (move ? onMove(destination) : onDelete())) setAction(undefined);
    } catch (error) {
      setError(localizedError(error, t));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            ref={trigger}
            type="button"
            variant="ghost"
            size="icon"
            className="sidebar-note-menu"
            aria-label={t("Actions for “{title}”").replace("{title}", () => title)}
          >
            <MoreHorizontal aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem aria-haspopup="dialog" onSelect={() => begin("move")}>
            {t("Move…")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem aria-haspopup="dialog" variant="destructive" onSelect={() => begin("delete")}>
            <Trash2 aria-hidden />
            {t("Delete")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {action && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !busy) setAction(undefined);
          }}
        >
          <DialogContent
            closeDisabled={busy}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              trigger.current?.focus();
            }}
          >
            <form className="grid gap-4" onSubmit={(event) => void submit(event)}>
              <DialogHeader>
                <DialogTitle>
                  {move ? t("Move “{title}”").replace("{title}", () => title) : t("Delete note?")}
                </DialogTitle>
                {!move && (
                  <DialogDescription>
                    {t("“{title}” will be moved to Trash.").replace("{title}", () => title)}
                  </DialogDescription>
                )}
              </DialogHeader>
              {move && (
                <div className="grid gap-2">
                  <label htmlFor={locationId}>{t("New location")}</label>
                  <Select value={destination} onValueChange={setDestination} disabled={busy}>
                    <SelectTrigger id={locationId} className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="notes">{t("No folder")}</SelectItem>
                      <SelectItem value="archive">
                        {t("Smart folders")} / {t("Archive")}
                      </SelectItem>
                      <SelectItem value="templates">
                        {t("Smart folders")} / {t("Templates")}
                      </SelectItem>
                      {folders
                        .filter((folder) => folder.filter === null)
                        .map((folder) => (
                          <SelectItem key={folder.id} value={folder.id}>
                            {folderPaths?.folderPath(folder.id).join(" / ")}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
              {error && (
                <p role="alert" className="text-destructive">
                  {error}
                </p>
              )}
              <DialogFooter>
                <Button type="button" variant="outline" disabled={busy} onClick={() => setAction(undefined)}>
                  {t("Cancel")}
                </Button>
                <Button type="submit" variant={move ? "default" : "destructive"} disabled={busy}>
                  {busy && <LoaderCircle aria-hidden className="animate-spin" />}
                  {t(move ? "Move" : "Delete")}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
