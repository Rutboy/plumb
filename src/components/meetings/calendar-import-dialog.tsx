import { focusCalendarTrigger } from "./calendar-focus";
import { local } from "@/platform";
import { editorText } from "@/i18n";
import { useEffect, useRef, useState } from "react";
import { FileUp, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useJournalController } from "@/components/journal/shared/journal-controller";
import { CalendarFields } from "./calendar-fields";
import { SettingsHelp } from "@/components/settings/settings-help";
import { Spinner } from "@/components/ui/spinner";
import { useCalendarImportJob } from "./use-calendar-import-job";
import { useMeetingsSession } from "./meetings-session";
import { getLanguage } from "@/i18n";
import type { CalendarJob, ImportCounts } from "@/model";
import styles from "./meetings.module.css";
function FileSource({
  onFile,
  onPick,
  error,
  retry,
}: {
  onFile(file: File): void;
  onPick(): void;
  error: string;
  retry?: () => void;
}) {
  const [dragActive, setDragActive] = useState(false);
  return (
    <div className={styles.form}>
      <div
        aria-label={editorText("Область загрузки календаря")}
        className={`grid min-h-28 place-items-center rounded-xl border border-dashed p-4 text-center transition-colors ${dragActive ? "border-primary bg-primary/5" : "border-border bg-muted/30"}`}
        onDragEnter={(event) => {
          event.preventDefault();
          setDragActive(true);
        }}
        onDragOver={(event) => event.preventDefault()}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragActive(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          setDragActive(false);
          const file = event.dataTransfer.files[0];
          if (file) onFile(file);
        }}
      >
        <div className="grid justify-items-center gap-2 text-muted-foreground">
          <FileUp aria-hidden="true" className="size-5" />
          <span>{editorText("Перетащите файл сюда")}</span>
          <span className="ui-meta">{editorText(".ics, до 32 МБ")}</span>
        </div>
      </div>
      {error && (
        <p className="text-destructive" role="alert">
          {error}
        </p>
      )}
      <Button type="button" variant="outline" onClick={onPick}>
        <Upload aria-hidden="true" />
        {retry ? editorText("Выбрать другой файл") : editorText("Выбрать файл")}
      </Button>
      {retry && (
        <Button type="button" onClick={retry}>
          {editorText("Повторить")}
        </Button>
      )}
    </div>
  );
}

const plurals = new Intl.PluralRules("ru");
function counted(count: number, one: string, few: string, many: string) {
  if (getLanguage() === "en") return count + " " + (count === 1 ? "event" : "events");
  const form = plurals.select(count);
  return `${count} ${form === "one" ? one : form === "few" ? few : many}`;
}
const eventCount = (count: number) => counted(count, "событие", "события", "событий");
const warningText: Record<string, string> = {
  UNSUPPORTED_ATTACHMENTS: "Внешние вложения не загружаются.",
  UNSUPPORTED_ALARMS: "Напоминания и действия календаря не переносятся.",
  UNSUPPORTED_COMPONENTS: "Задачи и другие элементы вне событий не переносятся.",
};
function ImportSummary({ preview }: { preview: CalendarJob["summary"] }) {
  if (!preview) return null;
  const { eventCount: total, seriesCount, range, warnings, invalidCount } = preview;
  const helpWarnings = warnings.flatMap((code) => (warningText[code] ? [editorText(warningText[code])] : []));
  return (
    <div className={styles.field}>
      <div className={styles.importHelpRow}>
        <p>{total ? eventCount(total) : editorText("В календаре пока нет событий")}</p>
        {Boolean(total || helpWarnings.length) && (
          <SettingsHelp label={editorText("Об импортируемых событиях")}>
            <span className="grid gap-1">
              <span>
                {editorText("Повторяющихся серий:")} {seriesCount}.
              </span>
              {range.from && (
                <span>
                  {editorText("Исходные даты:")} {range.from}
                  {range.to && range.to !== range.from ? ` — ${range.to}` : ""}.
                </span>
              )}
              {range.unbounded && <span>{editorText("Есть повторения без конечной даты.")}</span>}
              {helpWarnings.map((warning) => (
                <span key={warning}>{warning}</span>
              ))}
            </span>
          </SettingsHelp>
        )}
      </div>
      {invalidCount > 0 && (
        <p className="text-destructive" role="alert">
          {editorText("Повреждённые события будут пропущены:")} {invalidCount}.
        </p>
      )}
    </div>
  );
}

function ImportProgress({ status, name }: { status: string; name?: string }) {
  return (
    <div role="status" className={styles.importProgress}>
      <Spinner aria-hidden="true" className="size-5 text-primary motion-reduce:animate-none" />
      <span>{status}</span>
      {name && <span className="ui-meta">{name}</span>}
    </div>
  );
}

export function CalendarImportDialog({
  onClose,
  subscription = false,
  target: initialTarget,
  trigger: opener,
}: {
  subscription?: boolean;
  target?: string;
  trigger?: HTMLElement | null;
  onClose(): void;
}) {
  const journal = useJournalController();
  const { timeZone } = useMeetingsSession();
  const { job, subscribe, clearProblem, problem, filename, busy, retry, choose, cancel, confirm, close } =
    useCalendarImportJob(timeZone, onClose);
  const [url, setUrl] = useState("");
  const isFile = !(job?.subscription ?? subscription);
  const replacement = job ? job.target : initialTarget;
  const title = isFile
    ? "Импорт календаря"
    : replacement
      ? "Изменить ссылку календаря"
      : "Добавить календарь по ссылке";
  const existing = journal.data.calendars.find((c) => c.id === replacement);
  const [spaces, setSpaces] = useState<string[]>([
    journal.spaces.find((s) => s.isSystem)?.id ?? journal.activeSpace.id,
  ]);
  const [nameDraft, setName] = useState<string>();
  const [color, setColor] = useState("blue");
  const [target, setTarget] = useState("new");
  const [version, checkAgain] = useState(0);
  const [check, setCheck] = useState<{ key: string; counts?: ImportCounts }>();
  const [trigger] = useState(() => opener ?? (document.activeElement as HTMLElement | null));
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!busy && !isFile && (!job || job.state === "failed"))
      document.getElementById("calendar-subscription-url")?.focus();
    else heading.current?.focus({ preventScroll: true });
  }, [busy, job?.state, isFile]);
  const preview = job?.summary;
  const name =
    nameDraft ??
    (
      preview?.name ||
      job?.filename.replace(/\.ics$/i, "") ||
      (isFile ? "iCalendar" : editorText("Календарь по ссылке"))
    ).slice(0, 200);
  const selected = journal.data.calendars.find((c) => !c.subscription && c.id === target);
  const workspace = journal.activeSpace.id;
  const id = job?.id;
  const key = selected && id && job?.state === "ready" ? JSON.stringify([id, target, version]) : null;
  useEffect(() => {
    if (!key || !id) return;
    let current = true;
    local.checkCalendar(workspace, id, target).then(
      (counts) => {
        if (current) setCheck({ key, counts });
      },
      () => {
        if (current) setCheck({ key });
      },
    );
    return () => {
      current = false;
    };
  }, [workspace, key, id, target]);
  const checked = check?.key === key ? check : undefined;
  const duplicates = checked?.counts?.duplicates ?? 0,
    conflicts = checked?.counts?.conflicts ?? 0;
  const result = job?.result;
  const canConfirm = replacement
    ? Boolean(existing?.subscription)
    : target === "new"
      ? Boolean(name.trim() && spaces.length)
      : Boolean(selected && checked?.counts?.added);
  const cancelAction = (
    <Button type="button" variant="ghost" onClick={() => void cancel()}>
      {editorText("Отменить")}
    </Button>
  );
  const closeAction = (
    <Button type="button" variant="ghost" onClick={close}>
      {editorText("Закрыть")}
    </Button>
  );
  const confirmed = job?.state === "queued" || Boolean(job?.destination);
  let body: React.ReactNode, footer: React.ReactNode;
  if (busy) {
    body = (
      <ImportProgress
        status={editorText(
          confirmed
            ? isFile
              ? "Импортируем события"
              : replacement
                ? "Меняем ссылку"
                : "Подключаем календарь"
            : "Подготавливаем календарь",
        )}
        name={
          confirmed
            ? job?.destination?.kind === "new"
              ? job.destination.name
              : (existing?.name ?? selected?.name ?? name)
            : (job?.filename ?? filename)
        }
      />
    );
    if (job)
      footer = (
        <>
          {cancelAction}
          {confirmed && closeAction}
        </>
      );
  } else if (retry) {
    body = (
      <div className={styles.field} role="alert">
        <p>{problem}</p>
      </div>
    );
    footer = (
      <>
        {job?.state === "queued" && cancelAction}
        <Button type="button" onClick={retry}>
          {editorText("Повторить")}
        </Button>
      </>
    );
  } else if (result) {
    body = (
      <div className={styles.field} role="alert">
        <p>
          {editorText("Импортировано")} {eventCount(result.added)}
        </p>
        <p className="text-destructive">
          {result.invalidCount > 0 && (
            <>
              {editorText("Повреждённых событий:")} {result.invalidCount}.{" "}
            </>
          )}
          {result.conflicts > 0 && (
            <>
              {editorText("Конфликтов:")} {result.conflicts}.
            </>
          )}
        </p>
        <p className="ui-meta">{editorText("Существующие события сохранены.")}</p>
      </div>
    );
    footer = closeAction;
  } else if (job?.state === "ready" && preview) {
    body = (
      <>
        {!replacement && <ImportSummary preview={preview} />}
        {isFile && (
          <div className={styles.field}>
            <Label htmlFor="calendar-import-target">{editorText("Куда импортировать")}</Label>
            <Select
              value={target}
              onValueChange={(value) => {
                setTarget(value);
                checkAgain((v) => v + 1);
              }}
            >
              <SelectTrigger id="calendar-import-target" className="w-full">
                <SelectValue placeholder={editorText("Выберите календарь")} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="new">{editorText("Новый календарь")}</SelectItem>
                {journal.data.calendars
                  .filter((c) => !c.subscription)
                  .map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          </div>
        )}
        {replacement ? (
          <div className={styles.field}>
            <p>{existing?.name}</p>
            <p className="text-destructive" role="alert">
              {editorText("Новая ссылка обновит события календаря.")}
            </p>
            <p className="ui-meta">{editorText("Связанные заметки сохранятся.")}</p>
          </div>
        ) : target === "new" ? (
          <CalendarFields
            name={name}
            onNameChange={setName}
            autoFocus={false}
            color={color}
            onColorChange={setColor}
            spaces={journal.spaces}
            selectedSpaces={spaces}
            onSpacesChange={setSpaces}
            spacesHint={spaces.length ? editorText("Календарь будет виден в выбранных пространствах.") : undefined}
          />
        ) : (
          <div className={styles.field}>
            {!selected ? (
              <p className="text-destructive" role="alert">
                {editorText("Этот календарь недоступен для импорта. Выберите другой.")}
              </p>
            ) : !checked ? (
              <p role="status" className="ui-meta">
                {editorText("Проверяем календарь…")}
              </p>
            ) : !checked.counts ? (
              <>
                <p role="alert" className="text-destructive">
                  {editorText("Не удалось проверить календарь.")}
                </p>
                <Button type="button" variant="outline" onClick={() => checkAgain((v) => v + 1)}>
                  {editorText("Повторить проверку")}
                </Button>
              </>
            ) : (
              <>
                {Boolean(duplicates || conflicts) && (
                  <p role="alert" className="text-destructive">
                    {duplicates > 0 && (
                      <>
                        {editorText("Дубликатов:")} {duplicates}.{" "}
                      </>
                    )}
                    {conflicts > 0 && (
                      <>
                        {editorText("Конфликтов:")} {conflicts}.{" "}
                      </>
                    )}
                    {editorText("Эти записи будут пропущены. Существующие события сохранятся.")}
                  </p>
                )}
                <p className="ui-meta">{editorText("События унаследуют видимость календаря.")}</p>
              </>
            )}
          </div>
        )}
        {problem && (
          <p role="alert" className="text-destructive">
            {problem}
          </p>
        )}
      </>
    );
    footer = (
      <>
        {cancelAction}
        <Button type="submit" disabled={!canConfirm}>
          {editorText(
            !isFile
              ? replacement
                ? "Заменить ссылку"
                : "Подключить календарь"
              : preview.eventCount === 0 && target === "new"
                ? "Создать календарь"
                : "Импортировать события",
          )}
        </Button>
      </>
    );
  } else if (!isFile) {
    body = (
      <div className={styles.field}>
        <div className={styles.importHelpRow}>
          <Label htmlFor="calendar-subscription-url">
            {editorText(replacement ? "Новая ссылка на календарь" : "Ссылка на календарь")}
          </Label>
          <SettingsHelp label={editorText("Какие ссылки поддерживаются")}>
            {editorText(
              "Вставьте публичную или закрытую ссылку iCal из настроек календаря. Поддерживаются HTTPS и webcal. Ссылка хранится в системном хранилище секретов.",
            )}
          </SettingsHelp>
        </div>
        <Input
          id="calendar-subscription-url"
          type="url"
          autoComplete="off"
          spellCheck={false}
          value={url}
          placeholder={editorText("https://… или webcal://…")}
          aria-invalid={Boolean(problem)}
          aria-describedby={problem ? "calendar-subscription-error" : "calendar-subscription-hint"}
          onChange={(event) => {
            setUrl(event.target.value);
            clearProblem();
          }}
        />
        {problem ? (
          <p id="calendar-subscription-error" className="text-destructive" role="alert">
            {problem}
          </p>
        ) : (
          <p id="calendar-subscription-hint" className="ui-meta">
            {editorText("События обновляются автоматически и доступны только для чтения.")}
          </p>
        )}
      </div>
    );
    footer = (
      <Button type="submit" disabled={!url.trim()}>
        {editorText("Продолжить")}
      </Button>
    );
  } else body = <FileSource onPick={() => void choose()} onFile={(file) => void choose(file)} error={problem} />;
  return (
    <Dialog
      open
      onOpenChange={(value) => {
        if (!value) close();
      }}
    >
      <DialogContent
        data-calendar-import=""
        aria-describedby={undefined}
        className={styles.colors + " " + styles.importDialog + " max-w-lg"}
        overlayClassName="bg-black/20 dark:bg-black/40 supports-backdrop-filter:backdrop-blur-none"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          requestAnimationFrame(() => {
            if (document.activeElement?.closest('[data-slot="dialog-content"]')) return;
            const labels = ["Открыть навигацию", "Встречи"].map(editorText);
            focusCalendarTrigger(
              trigger,
              ...Array.from(document.querySelectorAll<HTMLButtonElement>("button[aria-label]")).filter(
                (button) => button.ariaLabel === editorText("Добавить подключённый календарь"),
              ),
              ...Array.from(document.querySelectorAll<HTMLButtonElement>("button[aria-label]")).filter((button) =>
                labels.includes(button.ariaLabel ?? ""),
              ),
            );
          });
        }}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          heading.current?.focus({ preventScroll: true });
        }}
      >
        <form
          className={styles.form}
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (!isFile && !busy && !retry && (!job || job.state === "failed") && url.trim()) {
              subscribe(url.trim(), replacement ?? undefined);
              return;
            }
            if (!busy && !retry && canConfirm)
              confirm(
                replacement
                  ? { kind: "existing", id: replacement }
                  : target === "new"
                    ? { kind: "new", name: name.trim(), color, spaceIds: spaces }
                    : { kind: "existing", id: target },
              );
          }}
        >
          <DialogHeader>
            <DialogTitle ref={heading} tabIndex={-1} className="outline-none">
              {editorText(title)}
            </DialogTitle>
          </DialogHeader>
          {body}
          {footer && <DialogFooter>{footer}</DialogFooter>}
        </form>
      </DialogContent>
    </Dialog>
  );
}
