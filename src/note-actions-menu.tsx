import { useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import { Download, Ellipsis, FileText, History, Link2, LoaderCircle, Search, Trash2 } from "lucide-react";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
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
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "./components/ui/dropdown-menu";
import type { Translate } from "./i18n";
import type { MarkdownCommandControl } from "./lib/editor/kakdela-editor";
import { compareNoteNames } from "./lib/note-folder";
import type { Language, Note } from "./model";

function keepSubmenu(event: PointerEvent<HTMLDivElement>) {
  // When the popup flips left, the pointer can enter it before Radix receives its new direction.
  if (event.relatedTarget instanceof Element && event.relatedTarget.closest("[data-note-action-submenu]"))
    event.preventDefault();
}

/** Desktop composition and menu focus flow from KakDela components/note-actions-menu.tsx.
 * Plumb supplies its in-memory templates, editor commands and scoped native actions. */
export function NoteActionsMenu({
  currentId,
  notes,
  language,
  readOnly,
  draft,
  ready,
  exporting,
  trigger,
  commands,
  applyMarkdown,
  exportMarkdown,
  exportPdf,
  openHistory,
  openConnections,
  openDelete,
  restore,
  removePermanently,
  t,
}: {
  currentId: string;
  notes: Note[];
  language: Language;
  readOnly: boolean;
  draft: boolean;
  ready: boolean;
  exporting: boolean;
  trigger: RefObject<HTMLButtonElement | null>;
  commands(): MarkdownCommandControl | undefined;
  applyMarkdown(markdown: string, mode: "insert" | "replace"): boolean;
  exportMarkdown(): void;
  exportPdf?(): void;
  openHistory(): void;
  openConnections(): void;
  openDelete(): void;
  restore(): void;
  removePermanently(): void;
  t: Translate;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const menuOpenRef = useRef(false);
  const menuContent = useRef<HTMLDivElement>(null);
  const templatesTrigger = useRef<HTMLDivElement>(null);
  const exportTrigger = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const itemRefs = useRef(new Map<string, HTMLDivElement>());
  const appliedRef = useRef(false);
  const pendingRef = useRef(false);
  const dialogAction = useRef(false);

  function changeTemplatesOpen(open: boolean) {
    if (open) setExportOpen(false);
    setTemplatesOpen(open);
    if (open) {
      setQuery("");
      setError(false);
    }
  }
  function changeExportOpen(open: boolean) {
    if (open) changeTemplatesOpen(false);
    setExportOpen(open);
  }
  function changeMenuOpen(open: boolean) {
    menuOpenRef.current = open;
    if (open) {
      dialogAction.current = false;
      commands()?.captureSelection();
    } else {
      changeTemplatesOpen(false);
      setExportOpen(false);
    }
    setMenuOpen(open);
  }
  function apply(markdown: string, mode: "insert" | "replace") {
    try {
      if (!applyMarkdown(markdown, mode)) throw new Error("EDITOR_BUSY");
      appliedRef.current = true;
      pendingRef.current = false;
      setPending(null);
      changeMenuOpen(false);
    } catch {
      setError(true);
    }
  }
  function choose(note: Note) {
    setError(false);
    if (commands()?.isEmpty()) apply(note.markdown, "replace");
    else {
      pendingRef.current = true;
      setPending(note.markdown);
      changeMenuOpen(false);
    }
  }
  const choices = notes
    .filter((note) => note.area === "templates" && !note.deletedAt && note.id !== currentId)
    .sort((left, right) => compareNoteNames(left.title, right.title) || left.id.localeCompare(right.id));
  const displayTitle = (note: Note) => note.title.trim() || t("Untitled");
  const filtered = choices.filter((note) =>
    displayTitle(note).toLocaleLowerCase(language).includes(query.trim().toLocaleLowerCase(language)),
  );
  function searchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") return;
    event.stopPropagation();
    if (["ArrowDown", "ArrowUp", "Tab"].includes(event.key)) {
      event.preventDefault();
      const note = event.key === "ArrowUp" || (event.key === "Tab" && event.shiftKey) ? filtered.at(-1) : filtered[0];
      if (note) itemRefs.current.get(note.id)?.focus();
    } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (filtered[0]) choose(filtered[0]);
    }
  }
  function menuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Tab" && templatesOpen) {
      event.preventDefault();
      searchInput.current?.focus();
    }
  }
  function restoreFocus(event: Event) {
    event.preventDefault();
    if (menuOpenRef.current) {
      appliedRef.current = false;
      return;
    }
    if (appliedRef.current) {
      appliedRef.current = false;
      requestAnimationFrame(() => {
        if (!menuOpenRef.current) commands()?.focus();
      });
    } else if (!pendingRef.current && !dialogAction.current) {
      const active = document.activeElement;
      if (
        active &&
        active !== document.body &&
        active.isConnected &&
        active !== trigger.current &&
        !menuContent.current?.contains(active)
      )
        return;
      trigger.current?.focus({ preventScroll: true });
    }
  }
  function closeTemplate() {
    pendingRef.current = false;
    setPending(null);
    setError(false);
  }
  function openDialog(action: () => void) {
    dialogAction.current = true;
    action();
  }

  return (
    <>
      <DropdownMenu open={menuOpen} onOpenChange={changeMenuOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            ref={trigger}
            variant="ghost"
            size="icon"
            className="focus-visible:-outline-offset-2"
            aria-label={t("Note actions")}
            aria-busy={exporting}
          >
            {exporting ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Ellipsis aria-hidden="true" />}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          ref={menuContent}
          align="end"
          collisionPadding={8}
          aria-labelledby={undefined}
          aria-label={t("Note actions")}
          onCloseAutoFocus={restoreFocus}
          onKeyDown={menuKeyDown}
          className="min-w-52"
          onInteractOutside={(event) => {
            if (trigger.current?.contains(event.target as Node)) event.preventDefault();
          }}
        >
          {!readOnly && (
            <DropdownMenuSub open={templatesOpen} onOpenChange={changeTemplatesOpen}>
              <DropdownMenuSubTrigger ref={templatesTrigger} disabled={!ready} onPointerLeave={keepSubmenu}>
                {t("Templates")}
              </DropdownMenuSubTrigger>
              <DropdownMenuPortal>
                <DropdownMenuSubContent
                  data-note-action-submenu
                  aria-label={t("Templates")}
                  collisionPadding={8}
                  sideOffset={4}
                  className="w-72 max-w-[calc(100vw-1rem)] max-h-(--radix-dropdown-menu-content-available-height) overflow-y-auto"
                  onKeyDown={menuKeyDown}
                  onFocus={(event) => {
                    if (event.target !== event.currentTarget) return;
                    const content = event.currentTarget;
                    requestAnimationFrame(() => {
                      if (document.activeElement === content) searchInput.current?.focus();
                    });
                  }}
                  onEscapeKeyDown={(event) => {
                    if (!templatesOpen) return;
                    event.preventDefault();
                    changeTemplatesOpen(false);
                    requestAnimationFrame(() => templatesTrigger.current?.focus());
                  }}
                >
                  <div className="relative p-1">
                    <Search
                      aria-hidden="true"
                      className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                    />
                    <Input
                      ref={searchInput}
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                      onKeyDown={searchKeyDown}
                      type="search"
                      placeholder={t("Find a template…")}
                      aria-label={t("Find a template")}
                      className="min-h-control bg-muted/50 pl-8"
                    />
                  </div>
                  <div className="max-h-[min(20rem,45dvh)] overflow-y-auto overscroll-contain">
                    {error && (
                      <p role="alert" className="px-2 py-3 text-sm text-destructive">
                        {t("Could not apply template")}
                      </p>
                    )}
                    {choices.length === 0 ? (
                      <p className="px-2 py-3 text-sm text-muted-foreground">{t("No templates yet")}</p>
                    ) : filtered.length === 0 ? (
                      <p role="status" className="px-2 py-3 text-sm text-muted-foreground">
                        {t("Nothing found")}
                      </p>
                    ) : (
                      filtered.map((note, index) => (
                        <DropdownMenuItem
                          ref={(element) => {
                            if (element) itemRefs.current.set(note.id, element);
                            else itemRefs.current.delete(note.id);
                          }}
                          className="min-h-control"
                          key={note.id}
                          onKeyDown={(event) => {
                            if (index === 0 && event.key === "ArrowUp") {
                              event.preventDefault();
                              searchInput.current?.focus();
                            }
                          }}
                          onSelect={(event) => {
                            event.preventDefault();
                            choose(note);
                          }}
                        >
                          <span className="truncate">{displayTitle(note)}</span>
                        </DropdownMenuItem>
                      ))
                    )}
                  </div>
                </DropdownMenuSubContent>
              </DropdownMenuPortal>
            </DropdownMenuSub>
          )}
          {!draft && (
            <DropdownMenuSub open={exportOpen} onOpenChange={changeExportOpen}>
              <DropdownMenuSubTrigger ref={exportTrigger} onPointerLeave={keepSubmenu}>
                <Download aria-hidden="true" />
                {t("Export")}
              </DropdownMenuSubTrigger>
              <DropdownMenuPortal>
                <DropdownMenuSubContent
                  data-note-action-submenu
                  aria-label={t("Export")}
                  collisionPadding={8}
                  sideOffset={4}
                  className="min-w-48"
                  onEscapeKeyDown={(event) => {
                    if (!exportOpen) return;
                    event.preventDefault();
                    changeExportOpen(false);
                    requestAnimationFrame(() => exportTrigger.current?.focus());
                  }}
                >
                  <DropdownMenuItem disabled={exporting} onSelect={exportMarkdown}>
                    <FileText aria-hidden="true" />
                    {t("Markdown")}
                  </DropdownMenuItem>
                  {exportPdf && (
                    <DropdownMenuItem disabled={exporting} onSelect={exportPdf}>
                      <FileText aria-hidden="true" />
                      PDF
                    </DropdownMenuItem>
                  )}
                </DropdownMenuSubContent>
              </DropdownMenuPortal>
            </DropdownMenuSub>
          )}
          <DropdownMenuItem aria-haspopup="dialog" onSelect={() => openDialog(openConnections)}>
            <Link2 aria-hidden="true" />
            {t("Connections")}
          </DropdownMenuItem>
          {!draft && (
            <DropdownMenuItem aria-haspopup="dialog" onSelect={openHistory}>
              <History aria-hidden="true" />
              {t("Version history")}
            </DropdownMenuItem>
          )}
          {readOnly ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={restore}>{t("Restore")}</DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onSelect={removePermanently}>
                {t("Delete permanently")}
              </DropdownMenuItem>
            </>
          ) : (
            !draft && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" aria-haspopup="dialog" onSelect={() => openDialog(openDelete)}>
                  <Trash2 aria-hidden="true" />
                  {t("Delete note")}
                </DropdownMenuItem>
              </>
            )
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open) closeTemplate();
        }}
      >
        <DialogContent onCloseAutoFocus={restoreFocus}>
          <DialogHeader>
            <DialogTitle>{t("Apply template")}</DialogTitle>
            <DialogDescription>
              {t("This note already has content. Replace it or insert the template at the saved cursor position?")}
            </DialogDescription>
          </DialogHeader>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {t("Could not apply template")}
            </p>
          )}
          <DialogFooter className="flex-col sm:flex-col">
            <Button onClick={() => pending !== null && apply(pending, "replace")}>{t("Replace text")}</Button>
            <Button
              variant="outline"
              className="whitespace-normal"
              onClick={() => pending !== null && apply(pending, "insert")}
            >
              {t("Insert at cursor")}
            </Button>
            <Button variant="ghost" onClick={closeTemplate}>
              {t("Cancel")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
