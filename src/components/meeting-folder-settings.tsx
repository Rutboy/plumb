"use client";
import { editorText } from "@/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, FolderPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import type { ClientNoteFolder } from "@/lib/client/note-folders";
import { folderDisplayPaths } from "@/lib/regular-note-tree";
import { SettingsHelp } from "@/components/settings/settings-help";

export type MeetingFolderServices = {
  load(
    spaceId: string | undefined,
    signal: AbortSignal,
  ): Promise<{ folders: ClientNoteFolder[]; folderId: string | null; canEdit: boolean }>;
  select(spaceId: string | undefined, folderId: string | null): Promise<void>;
  create(name: string, parent: null): Promise<ClientNoteFolder>;
};

export function MeetingFolderSettings({
  spaceId,
  services,
  visible = true,
}: {
  spaceId?: string;
  services: MeetingFolderServices;
  visible?: boolean;
}) {
  const [visited, setVisited] = useState(visible);
  if (visible && !visited) setVisited(true);
  const [state, setState] = useState<{ folders: ClientNoteFolder[]; folderId: string | null; canEdit: boolean } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null),
    [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false),
    [name, setName] = useState("");
  const [open, setOpen] = useState(false),
    [search, setSearch] = useState("");
  const [retry, setRetry] = useState(0);
  const pending = useRef(false),
    mounted = useRef(false);
  const recovery = useRef<{ kind: "create" } | { kind: "select"; folderId: string | null } | null>(null);
  useEffect(() => {
    if (!visited) return;
    mounted.current = true;
    const controller = new AbortController();
    const loading = services.load(spaceId, controller.signal);
    void loading
      .then((result) => {
        if (!controller.signal.aborted) {
          setState(result);
          setError(null);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(editorText("Не удалось загрузить папки. Повторите действие."));
      });
    return () => {
      mounted.current = false;
      controller.abort();
    };
  }, [spaceId, retry, services, visited]);
  async function select(folderId: string | null) {
    await services.select(spaceId, folderId);
    if (mounted.current) setState((current) => (current ? { ...current, folderId } : current));
  }
  async function apply(folderId: string | null, create = false) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    recovery.current = create ? { kind: "create" } : { kind: "select", folderId };
    try {
      if (create) {
        const folder = await services.create(name, null);
        if (mounted.current) {
          setState((current) => (current ? { ...current, folders: [...current.folders, folder] } : current));
          setCreating(false);
          setName("");
        }
        recovery.current = { kind: "select", folderId: folder.id };
        await select(folder.id);
      } else await select(folderId);
      recovery.current = null;
    } catch (cause) {
      if (mounted.current)
        setError(
          cause instanceof Error && cause.message
            ? cause.message
            : editorText("Не удалось сохранить папку. Повторите действие."),
        );
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  const paths = useMemo(() => folderDisplayPaths(state?.folders ?? []), [state?.folders]);
  const options = useMemo(
    () => [
      {
        id: "root",
        get label() {
          return editorText("Сохранять в корень");
        },
      },
      ...[...(state?.folders ?? [])]
        .map((folder) => ({ id: folder.id, label: paths.get(folder.id) ?? folder.name }))
        .sort((a, b) => a.label.localeCompare(b.label, "ru")),
    ],
    [state?.folders, paths],
  );
  const query = search.trim().toLocaleLowerCase("ru");
  const filtered = options.filter((option) => option.label.toLocaleLowerCase("ru").includes(query));
  const selected = state?.folderId ?? "root";
  if (!visible) return null;
  return (
    <section
      className="grid min-w-0 gap-4 border-b pb-6"
      aria-label={editorText("Папка для заметок встреч")}
      aria-busy={!state && !error}
    >
      <div className="grid gap-2">
        <div className="flex items-center gap-2">
          <Label htmlFor="meeting-folder">{editorText("Папка для заметок встреч")}</Label>
          <SettingsHelp label={editorText("О папке для заметок встреч")} descriptionId="meeting-folder-description">
            {editorText("Для новых заметок в текущем пространстве. Уже созданные заметки останутся на месте.")}
          </SettingsHelp>
        </div>
        <Popover
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            if (next) setSearch("");
          }}
        >
          <PopoverTrigger asChild>
            <Button
              id="meeting-folder"
              type="button"
              variant="outline"
              role="combobox"
              aria-expanded={open}
              aria-describedby="meeting-folder-description"
              disabled={!state || !state.canEdit || busy}
              className="h-auto w-full min-w-0 justify-between text-left whitespace-normal"
            >
              <span className={`min-w-0 break-words${selected === "root" ? " text-muted-foreground" : ""}`}>
                {state
                  ? (options.find((option) => option.id === selected)?.label ?? editorText("Сохранять в корень"))
                  : error
                    ? editorText("Папки недоступны")
                    : editorText("Загрузка папок…")}
              </span>
              <ChevronDown aria-hidden="true" className="size-4 text-muted-foreground" />
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            aria-label={editorText("Выбор папки")}
            className="w-[var(--radix-popover-trigger-width)] p-0"
            onCloseAutoFocus={(event) => {
              if (creating) event.preventDefault();
            }}
          >
            <Command label={editorText("Поиск папок")} shouldFilter={false} className="min-h-0">
              <CommandInput
                aria-label={editorText("Поиск папок")}
                placeholder={editorText("Найти папку…")}
                value={search}
                onValueChange={setSearch}
              />
              <div className="shrink-0 border-b p-1">
                <Button
                  type="button"
                  variant="ghost"
                  className="w-full justify-start"
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") event.stopPropagation();
                  }}
                  onClick={() => {
                    setOpen(false);
                    setCreating(true);
                  }}
                >
                  <FolderPlus aria-hidden="true" />
                  {editorText("Новая папка…")}
                </Button>
              </div>
              <CommandList className="min-h-0">
                <CommandEmpty>{editorText("Папки не найдены")}</CommandEmpty>
                <CommandGroup>
                  {filtered.map((option) => (
                    <CommandItem
                      key={option.id}
                      value={option.id}
                      data-checked={selected === option.id}
                      className="min-w-0 whitespace-normal"
                      onSelect={() => {
                        setOpen(false);
                        void apply(option.id === "root" ? null : option.id);
                      }}
                    >
                      <span className="min-w-0 break-words">{option.label}</span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
      </div>
      {creating && (
        <form
          className="grid gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void apply(null, true);
          }}
        >
          <Label htmlFor="meeting-folder-name">{editorText("Название новой папки")}</Label>
          <Input
            id="meeting-folder-name"
            autoFocus
            value={name}
            maxLength={200}
            disabled={busy}
            onChange={(event) => setName(event.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy || !name.trim()}>
              {editorText("Создать и выбрать")}
            </Button>
            <Button type="button" variant="ghost" disabled={busy} onClick={() => setCreating(false)}>
              {editorText("Отмена")}
            </Button>
          </div>
        </form>
      )}
      {busy && (
        <p role="status" className="text-sm text-muted-foreground">
          {editorText("Сохранение…")}
        </p>
      )}
      {error && (
        <div role="alert" className="grid gap-2 text-sm text-destructive">
          <p>{error}</p>
          <Button
            variant="ghost"
            className="w-fit"
            disabled={busy}
            onClick={() => {
              const action = recovery.current;
              if (action?.kind === "select") void apply(action.folderId);
              else if (action?.kind === "create") void apply(null, true);
              else setRetry((value) => value + 1);
            }}
          >
            {editorText("Повторить")}
          </Button>
        </div>
      )}
    </section>
  );
}
