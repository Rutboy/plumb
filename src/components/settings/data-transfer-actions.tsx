import { useEffect, useRef, useState } from "react";
import { Download, Upload, FolderOpen, FileArchive, LoaderCircle } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ItemGroup, Item } from "@/components/ui/item";
import type { Language, Named } from "@/model";
import { local } from "@/platform";
import {
  inspect,
  verifiedImport,
  exportPackage,
  checkRestore,
  conflicts,
  type Preview,
  type Mapping,
  type Library,
} from "@/lib/transfer";

import { normalizedSpaceName } from "@/lib/space";

type Props = {
  disabled?: boolean;
  language: Language;
  spaces: readonly Named[];
  workspace: string;
  flush(): Promise<boolean>;
  refresh(): Promise<void>;
};
type Result = Awaited<ReturnType<typeof verifiedImport>>["report"] & { folders: number };

export function DataTransferActions(props: Props) {
  const [mode, setMode] = useState<"import" | "export">();
  const ru = props.language === "ru";
  return (
    <div className="grid gap-2">
      <h3>{ru ? "Перенос заметок" : "Note transfer"}</h3>
      <p className="ui-meta text-muted-foreground">
        {ru
          ? "ZIP содержит заметки и вложения. Для переноса истории, расписаний задач и всей библиотеки используйте резервную копию."
          : "ZIP includes notes and attachments. Use a backup for history, task schedules and full library recovery."}
      </p>
      <ItemGroup className="gap-2">
        <Item className="p-0">
          <Button
            variant="ghost"
            className="w-full justify-start px-3 md:w-fit"
            disabled={props.disabled}
            onClick={() => setMode("import")}
          >
            <Upload aria-hidden="true" />
            {ru ? "Импортировать заметки" : "Import notes"}
          </Button>
        </Item>
        <Item className="p-0">
          <Button
            variant="ghost"
            className="w-full justify-start px-3 md:w-fit"
            disabled={props.disabled}
            onClick={() => setMode("export")}
          >
            <Download aria-hidden="true" />
            {ru ? "Экспортировать заметки" : "Export notes"}
          </Button>
        </Item>
      </ItemGroup>
      {mode && <TransferDialog {...props} importing={mode === "import"} close={() => setMode(undefined)} />}
    </div>
  );
}

function TransferDialog({
  language,
  spaces,
  workspace,
  flush,
  refresh,
  importing,
  close,
}: Props & { importing: boolean; close(): void }) {
  const tr = (ru: string, en: string) => (language === "ru" ? ru : en);
  const [preview, setPreview] = useState<Preview>();
  const [library, setLibrary] = useState<Library>();
  const [mapping, map] = useState<Mapping>(new Map());
  const [selected, select] = useState(spaces.map((s) => s.id));
  const [merge, confirm] = useState(false);
  const [busy, status] = useState("");
  const [compact, setCompact] = useState(false);
  const [error, fail] = useState("");
  const [recovery, recover] = useState("");
  const [checking, check] = useState(importing);
  useEffect(() => {
    if (!importing) return;
    const operation = localStorage.getItem("plumb.pendingImport");
    if (!operation) {
      check(false);
      return;
    }
    void local
      .importResult(operation)
      .then((count) => {
        recover(
          count === null
            ? tr("Предыдущий импорт прерван до сохранения.", "Previous import stopped before saving.")
            : tr(
                "Предыдущий импорт сохранён. Новый импорт создаст копии.",
                "Previous import was saved. Importing again creates copies.",
              ),
        );
        localStorage.removeItem("plumb.pendingImport");
        check(false);
      })
      .catch(() => fail(tr("Не удалось проверить предыдущую операцию.", "Could not verify previous import.")));
  }, [importing, language]);
  const [result, finish] = useState<Result>();
  const [filename, saved] = useState("");
  const operationId = useRef("");
  const active = useRef(false),
    cancelled = useRef(false),
    saving = useRef(false),
    pending = useRef("");
  const complete = !!result || !!filename;
  const destinations = [...mapping.values()].map((d) => d.id);
  const names = new Set(spaces.map((space) => normalizedSpaceName(space.name)));
  const duplicateNames = new Set<string>();
  for (const [source, destination] of mapping) {
    if (!destination.name?.trim()) continue;
    const key = normalizedSpaceName(destination.name);
    if (names.has(key)) duplicateNames.add(source);
    names.add(key);
  }
  const duplicateMessage = tr(
    "Пространство с таким названием уже существует.",
    "A workspace with this name already exists.",
  );
  const shared = destinations.length !== new Set(destinations).size;
  const collisions = preview && library ? conflicts(preview, mapping, library) : 0;
  const issues = result?.issues ?? preview?.issues ?? [];
  const reasons = {
    anchor: tr("Ссылка ведёт на заметку без перехода к заголовку", "Linked to note without heading navigation"),
    escaped: tr("Возможная wiki-ссылка оставлена текстом", "Possible wiki link retained as text"),
    unused: tr("Ресурс не используется", "Unused resource"),
    empty: tr("Пустая заметка", "Empty note"),
    encoding: tr("Нужен текст UTF-8", "Expected UTF-8 text"),
    onDemand: tr(
      "Оригинал сохранён. Просмотр будет проверен при открытии заметки.",
      "Original saved. Preview will be checked when you open the note.",
    ),
    previewFailed: tr(
      "Оригинал сохранён. Предпросмотр изображения недоступен.",
      "Original saved. Image preview unavailable.",
    ),
    previewSize: tr(
      "Оригинал сохранён. Разрешение слишком велико для просмотра.",
      "Original saved. Resolution too high to preview.",
    ),
    assetSize: tr("Превышен размер вложения", "Attachment too large"),
    size: tr("Превышен размер файла", "File too large"),
    date: tr("Несуществующая дата", "Invalid date"),
    name: tr("Недопустимое имя или путь", "Invalid name or path"),
    missing: tr("Нет в выбранных файлах", "Missing from selection"),
    damaged: tr("Повреждённый файл", "Damaged file"),
    ambiguous: tr("Несколько совпадений", "Multiple matches"),
    link: tr("Цель не найдена", "Unresolved link"),
    excluded: tr("Пространство исключено", "Workspace excluded"),
    unsupported: tr("Не поддерживается", "Unsupported"),
  };
  function change(source: string, value?: { id: string; name?: string }) {
    const next = new Map(mapping);
    if (value) next.set(source, value);
    else next.delete(source);
    map(next);
    confirm(false);
  }
  async function run(task: (session: string, limit: number) => Promise<void>) {
    if (active.current || complete || checking) return;
    active.current = true;
    cancelled.current = false;
    fail("");
    status(tr("Подготовка…", "Preparing…"));
    const session = crypto.randomUUID();
    operationId.current = session;
    const timer = setInterval(() => {
      if (cancelled.current || saving.current) return;
      void local
        .transferProgress(session)
        .then((bytes) => {
          if (bytes && operationId.current === session && !saving.current)
            status(tr("Скопировано ", "Copied ") + Math.ceil(bytes / 1048576) + tr(" МиБ", " MiB"));
        })
        .catch(() => {});
    }, 400);
    try {
      if (!(await flush())) throw new Error("save");
      if (cancelled.current) return;
      const limit = await local.beginTransfer(session);
      if (!cancelled.current) await task(session, limit);
    } catch (err) {
      if (!cancelled.current && err === "too_large" && !importing) {
        setCompact(true);
        fail(
          compact
            ? tr(
                "Освободите память или восстановите резервную копию на компьютере с большей памятью и экспортируйте оттуда.",
                "Free memory or restore a backup on a computer with more memory and export there.",
              )
            : tr(
                "Недостаточно памяти. При повторном экспорте пути в ZIP будут короче. Plumb восстановит названия и папки из индекса.",
                "Not enough memory. Retry to use shorter ZIP paths. Plumb restores names and folders from the index.",
              ),
        );
        return;
      }
      if (!cancelled.current && err === "space_name_conflict") fail(duplicateMessage);
      else if (!cancelled.current)
        fail(
          err === "too_large"
            ? tr(
                "Недостаточно памяти или превышен лимит формата. Освободите память или проверьте файлы.",
                "Memory or format limit reached. Free memory or check the files.",
              )
            : err === "conflict"
              ? tr("Данные изменились. Выберите источник заново.", "Data changed. Select the source again.")
              : tr(
                  "Не удалось завершить перенос. Проверьте сохранение заметок, пути, файлы и свободное место.",
                  "Transfer failed. Check pending saves, paths, files and free space.",
                ),
        );
    } finally {
      clearInterval(timer);
      operationId.current = "";
      await local.endTransfer(session, cancelled.current ? undefined : pending.current).catch(() => {});
      active.current = false;
      saving.current = false;
      status("");
    }
  }
  async function pick(folder: boolean, ticket?: string) {
    await run(async (session) => {
      const selection = await local.prepareNotes(session, folder, ticket);
      if (!selection) return;
      if (cancelled.current) {
        await local.discardNotes(selection.operation);
        return;
      }
      if (pending.current) await local.discardNotes(pending.current);
      pending.current = "";
      setPreview(undefined);
      setLibrary(undefined);
      const next = inspect(selection);
      const snapshot = await local.transferSnapshot(
        session,
        spaces.map((s) => s.id),
        next.notes.flatMap((n) => (n.day ? [n.day] : [])),
      );
      if (cancelled.current) {
        await local.discardNotes(selection.operation);
        return;
      }
      const first = next.spaces.keys().next().value;
      map(first === undefined ? new Map() : new Map([[first, { id: workspace }]]));
      confirm(false);
      pending.current = selection.operation;
      setPreview(next);
      setLibrary(snapshot);
    });
  }
  const drop = useRef(pick);
  drop.current = pick;
  useEffect(() => {
    if (!importing) return;
    const listener = local.onDrop(({ x, y, ticket }) => {
      if (document.elementFromPoint(x, y)?.closest("[data-note-import]")) void drop.current(false, ticket);
    });
    return () => {
      void listener.then((stop) => stop());
      if (pending.current) void local.discardNotes(pending.current);
    };
  }, [importing]);
  async function progress(done: number, total: number) {
    if (done % (total > 2000 ? 64 : 4) === 0) {
      status(tr("Обработка ", "Processing ") + (done + 1) + " / " + total);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    if (cancelled.current) throw new Error("cancel");
  }
  function publish() {
    if (cancelled.current) throw new Error("cancel");
    saving.current = true;
    status(tr("Сохранение…", "Saving…"));
  }
  async function submit() {
    await run(async (session, limit) => {
      if (!importing) {
        const snapshot = await local.transferSnapshot(session, selected);
        const bodies = local.transferBodies(session, undefined, false, limit);
        const pkg = await exportPackage(snapshot, progress, bodies, compact);
        await bodies.flush();
        await checkRestore(
          pkg,
          snapshot.assets,
          local.transferBodies(session, undefined, true, limit).read,
          limit,
          progress,
        );
        status(tr("Запись ZIP…", "Writing ZIP…"));
        saved(await local.exportNotes(session, pkg));
        return;
      }
      if (!preview || !library) return;
      const bodies = local.transferBodies(session, preview.selection.operation, false, limit);
      const { payload, report } = await verifiedImport(
        preview,
        mapping,
        library,
        progress,
        async (asset) => {
          if (cancelled.current) throw new Error("cancel");
          return local.validTransferImage(preview.selection.operation, asset.id, asset.size, () => cancelled.current);
        },
        bodies,
      );
      await bodies.flush();
      if (!payload.notes.length) {
        finish({ ...report, folders: 0 });
        return;
      }
      publish();
      localStorage.setItem("plumb.pendingImport", payload.operation);
      const folders = await local.commitNotes(session, payload).catch(async (err) => {
        const prior = await local.importResult(payload.operation);
        if (prior === null) {
          localStorage.removeItem("plumb.pendingImport");
          throw err;
        }
        return prior;
      });
      localStorage.removeItem("plumb.pendingImport");
      finish({ ...report, folders });
      try {
        await refresh();
      } catch {
        fail(tr("Сохранено. Перезапустите приложение, чтобы обновить список.", "Saved. Restart to refresh the list."));
      }
    });
  }
  const ready = importing
    ? preview &&
      mapping.size > 0 &&
      duplicateNames.size === 0 &&
      (!shared || merge) &&
      [...mapping.values()].every((d) => d.name === undefined || d.name.trim())
    : selected.length > 0;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !active.current) close();
      }}
    >
      <DialogContent
        closeDisabled={!!busy}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        onEscapeKeyDown={(e) => {
          if (active.current) e.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {complete
              ? issues.length
                ? tr("Импорт с предупреждениями", "Imported with warnings")
                : tr("Готово", "Done")
              : importing
                ? tr("Импорт заметок", "Import notes")
                : tr("Экспорт заметок", "Export notes")}
          </DialogTitle>
          <DialogDescription>
            {filename
              ? tr("Сохранено в «Загрузки» — ", "Saved to Downloads — ") + filename
              : result
                ? tr("Результаты переноса", "Transfer results")
                : importing
                  ? tr(
                      "Файл с именем 2026-03-01.md попадёт в Журнал. Текст за совпадающие даты добавится через разделитель.",
                      "A file named 2026-03-01.md goes to Journal. Matching days are appended with a separator.",
                    )
                  : tr(
                      "Выберите пространства. В ZIP войдут Архив и Шаблоны. Корзина исключена.",
                      "Choose workspaces. ZIP includes Archive and Templates and excludes Trash.",
                    )}
          </DialogDescription>
        </DialogHeader>
        {!complete && recovery && <p role="status">{recovery}</p>}
        {!complete &&
          (importing ? (
            <div className="grid min-w-0 gap-4">
              <div
                data-note-import=""
                className="grid min-h-28 place-items-center rounded-xl border border-dashed border-border bg-muted/30 p-4 text-center text-muted-foreground"
              >
                <FileArchive aria-hidden="true" className="size-5" />
                <span>{tr("Перетащите файлы или папку сюда", "Drop files or a folder here")}</span>
                <span className="ui-meta">
                  .md · .markdown · .txt · .zip ·{" "}
                  {tr(
                    "до 256 МиБ, для ZIP Plumb действуют отдельные ограничения",
                    "up to 256 MiB, separate limits for Plumb ZIPs",
                  )}
                </span>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                <Button variant="outline" disabled={!!busy} onClick={() => void pick(false)}>
                  <Upload aria-hidden="true" />
                  {tr("Выбрать файлы", "Choose files")}
                </Button>
                <Button variant="outline" disabled={!!busy} onClick={() => void pick(true)}>
                  <FolderOpen aria-hidden="true" />
                  {tr("Выбрать папку", "Choose folder")}
                </Button>
              </div>
              {preview && (
                <>
                  <p>
                    {tr("Найдено заметок", "Notes found")} · {preview.found} ·{" "}
                    {tr("Будут дополнены дни", "Days to append")} · {collisions}
                  </p>
                  {!preview.notes.length && <p role="status">{tr("Нет подходящих заметок", "No eligible notes")}</p>}
                  {[...preview.spaces].map(([source, label]) => {
                    const dest = mapping.get(source);
                    const name = label || tr("Пространство назначения", "Destination workspace");
                    return (
                      <div className="grid min-w-0 gap-2" key={source}>
                        <Label htmlFor={"to-" + source}>{name}</Label>
                        <Select
                          disabled={!!busy}
                          value={!dest ? "skip" : dest.name !== undefined ? "new" : dest.id}
                          onValueChange={(id) =>
                            change(
                              source,
                              id === "skip"
                                ? undefined
                                : id === "new"
                                  ? { id: crypto.randomUUID(), name: label }
                                  : { id },
                            )
                          }
                        >
                          <SelectTrigger id={"to-" + source} className="w-full">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {spaces.map((space) => (
                              <SelectItem key={space.id} value={space.id}>
                                {space.name}
                              </SelectItem>
                            ))}
                            <SelectItem value="new">{tr("Новое пространство", "New workspace")}</SelectItem>
                            <SelectItem value="skip">{tr("Исключить", "Exclude")}</SelectItem>
                          </SelectContent>
                        </Select>
                        {dest?.name !== undefined && (
                          <Input
                            disabled={!!busy}
                            aria-label={tr("Название пространства", "Workspace name")}
                            aria-invalid={duplicateNames.has(source)}
                            aria-describedby={duplicateNames.has(source) ? "duplicate-" + source : undefined}
                            value={dest.name}
                            maxLength={200}
                            onChange={(e) => change(source, { ...dest, name: e.target.value })}
                          />
                        )}
                        {duplicateNames.has(source) && (
                          <p id={"duplicate-" + source} role="alert" className="text-sm text-destructive">
                            {duplicateMessage}
                          </p>
                        )}
                      </div>
                    );
                  })}
                  {shared && (
                    <Label className="min-h-control">
                      <Checkbox disabled={!!busy} checked={merge} onCheckedChange={(v) => confirm(v === true)} />
                      {tr("Объединить пространства", "Merge workspaces")}
                    </Label>
                  )}
                </>
              )}
            </div>
          ) : (
            <div className="grid gap-2">
              {spaces.map((s) => (
                <Label className="min-h-control" key={s.id}>
                  <Checkbox
                    checked={selected.includes(s.id)}
                    disabled={!!busy}
                    onCheckedChange={(v) => select(v ? [...selected, s.id] : selected.filter((id) => id !== s.id))}
                  />
                  {s.name}
                </Label>
              ))}
            </div>
          ))}
        {result && (
          <dl className="grid gap-2">
            {Object.entries({
              found: tr("Найдено заметок", "Notes found"),
              imported: tr("Обработано без пропуска", "Note sources imported"),
              regular: tr("Создано заметок", "Notes created"),
              created: tr("Новые дни", "Days created"),
              appended: tr("Дополненные дни", "Days extended"),
              folders: tr("Новые папки", "Folders created"),
              image: tr("Изображения", "Images"),
              audio: tr("Аудио", "Audio"),
              file: tr("Файлы", "Files"),
              unused: tr("Неиспользованные ресурсы", "Unused resources"),
              unsupported: tr("Не поддерживается", "Unsupported"),
              unavailable: tr("Недоступные вложения", "Unavailable attachments"),
              links: tr("Предупреждения о связях", "Link warnings"),
              skipped: tr("Пропущено", "Skipped"),
            }).map(([field, label]) => (
              <div className="flex justify-between" key={field}>
                <dt>{label}</dt>
                <dd>{result[field as Exclude<keyof Result, "issues">]}</dd>
              </div>
            ))}
          </dl>
        )}
        {issues.length > 0 && (
          <div className="grid min-w-0 gap-2">
            <h3>
              {tr("Предупреждения", "Warnings")} · {issues.length}
            </h3>
            {[...new Set(issues.map((issue) => issue.path + " — " + reasons[issue.reason]))].map((text) => (
              <p className="ui-meta wrap-anywhere" key={text}>
                {text}
              </p>
            ))}
          </div>
        )}
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        {busy && (
          <div role="status" className="flex items-center gap-2">
            <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
            {busy}
          </div>
        )}
        <DialogFooter>
          <Button
            variant="outline"
            disabled={!!busy && saving.current}
            onClick={() => {
              if (active.current) {
                cancelled.current = true;
                void local.endTransfer(operationId.current).catch(() => {});
              } else close();
            }}
          >
            {complete ? tr("Готово", "Done") : tr("Отмена", "Cancel")}
          </Button>
          {!complete && (
            <Button disabled={!!busy || !ready} onClick={() => void submit()}>
              {importing ? tr("Импортировать", "Import") : tr("Экспорт ZIP", "Export ZIP")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
