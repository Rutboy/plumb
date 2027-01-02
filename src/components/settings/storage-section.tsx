import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Language } from "@/model";
import { local, type CleanupResult, type StorageReport } from "@/platform";

function size(value: number | null, ru: boolean) {
  if (value === null || !Number.isSafeInteger(value) || value < 0) return ru ? "Неизвестно" : "Unknown";
  const units = ru ? ["Б", "КБ", "МБ", "ГБ", "ТБ", "ПБ"] : ["B", "KB", "MB", "GB", "TB", "PB"];
  const index = Math.min(units.length - 1, Math.floor(Math.log10(Math.max(1, value)) / 3));
  return (value / 1000 ** index).toLocaleString(ru ? "ru" : "en", { maximumFractionDigits: 2 }) + " " + units[index];
}

function Breakdown({ title, rows, ru }: { title: string; rows: [string, string, number | null][]; ru: boolean }) {
  return (
    <div className="min-w-0">
      <h3 className="mb-2">{title}</h3>
      <dl className="divide-y text-sm">
        {rows.map(([id, name, bytes]) => (
          <div key={id} className="flex flex-wrap items-baseline justify-between gap-x-3 py-2">
            <dt className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">{name}</dt>
            <dd className="tabular-nums">{size(bytes, ru)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function StorageSection({
  language,
  refresh,
  busy,
  onCleanup,
}: {
  language: Language;
  refresh: number;
  busy: boolean;
  onCleanup: typeof local.cleanupStorage;
}) {
  const ru = language === "ru";
  const [report, setReport] = useState<StorageReport>();
  const [analyzed, setAnalyzed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [removing, setRemoving] = useState(false);
  const [result, setResult] = useState<CleanupResult>();
  const [error, setError] = useState("");
  const generation = useRef(0);
  const running = useRef(false);
  const analyze = useRef<HTMLButtonElement>(null);
  const remove = useRef<HTMLButtonElement>(null);
  const read = useCallback(async (preview = false) => {
    const id = ++generation.current;
    setLoading(true);
    setAnalyzed(false);
    try {
      const next = await local.storageReport();
      if (generation.current !== id) return;
      setReport(next);
      setAnalyzed(preview);
    } catch {
      if (generation.current === id) setReport(undefined);
    } finally {
      if (generation.current === id) setLoading(false);
    }
  }, []);
  useEffect(() => {
    function update() {
      if (!running.current) void read();
    }
    update();
    window.addEventListener("plumb-media-saved", update);
    return () => {
      generation.current++;
      window.removeEventListener("plumb-media-saved", update);
    };
  }, [read, refresh]);

  const plan = analyzed && !loading && report?.cleanup;
  const token = plan && !report?.partial && !plan.blocked && plan.bytes !== null && plan.fileCount > 0 && plan.token;
  async function cleanup() {
    if (!token || running.current || busy) return;
    running.current = true;
    setRemoving(true);
    setError("");
    setResult(undefined);
    let cancelled = false;
    try {
      const receipt = await onCleanup(token);
      if (receipt) setResult(receipt);
      else cancelled = true;
    } catch (reason) {
      setError(
        reason === "conflict"
          ? ru
            ? "Хранилище изменилось после анализа. Повторите анализ, чтобы обновить список."
            : "Storage changed. Analyze again to update the list."
          : reason === "busy"
            ? ru
              ? "Завершите операции и сохраните изменения перед очисткой."
              : "Finish pending operations and save your changes before cleanup."
            : ru
              ? "Не удалось подтвердить результат очистки. Повторите анализ."
              : "Could not confirm the cleanup result. Analyze again.",
      );
    } finally {
      await read(cancelled);
      running.current = false;
      setRemoving(false);
      requestAnimationFrame(() => (remove.current ?? analyze.current)?.focus({ preventScroll: true }));
    }
  }
  function cleanupStatus() {
    if (removing) return ru ? "Удаляем проверенные файлы…" : "Removing verified files…";
    if (result)
      return (
        <>
          {ru ? "Удалено файлов" : "Files removed"} · {result.removedFiles} ({size(result.removedBytes, ru)}).{" "}
          {ru ? "Сохранено" : "Kept"} · {result.skippedFiles}. {ru ? "Ошибок" : "Errors"} · {result.failedFiles}.
        </>
      );
    if (error || loading || !report || report.partial) return null;
    if (!plan) return ru ? "Объём очистки пока неизвестен." : "Removable size has not been calculated yet.";
    if (plan.blocked === "restart_required")
      return ru ? "После восстановления перезапустите Plumb." : "Restart Plumb after restoring a backup.";
    if (plan.blocked === "busy")
      return ru ? "Дождитесь завершения текущих операций." : "Wait for current operations to finish.";
    if (plan.blocked || plan.bytes === null || (plan.fileCount > 0 && !token))
      return ru ? "Безопасность очистки не подтверждена." : "Could not verify safe cleanup.";
    if (!token) return ru ? "Нет файлов для безопасной очистки." : "No files qualify for cleanup.";
    if (plan.totalCount !== null && plan.totalCount > plan.fileCount) {
      return ru ? (
        <>
          Всего файлов · {plan.totalCount} ({size(plan.totalBytes, ru)}). За один раз можно удалить до {plan.fileCount}{" "}
          ({size(plan.bytes, ru)}). Затем повторите анализ.
        </>
      ) : (
        <>
          {plan.totalCount} files in total ({size(plan.totalBytes, ru)}). Remove up to {plan.fileCount} (
          {size(plan.bytes, ru)}) at a time, then analyze again.
        </>
      );
    }
    return (
      <>
        {ru ? "Файлов" : "Files"} · {plan.fileCount}. {ru ? "Можно освободить до" : "Up to"} {size(plan.bytes, ru)}
        {ru ? "" : " removable"}.
      </>
    );
  }
  const disabled = busy || loading || removing;
  const c = report?.categories;
  return (
    <>
      <div className="grid min-w-0 gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3>{ru ? "Локальные данные" : "Local data"}</h3>
          <Button variant="ghost" disabled={disabled} onClick={() => void read()}>
            {!report && !loading ? (ru ? "Повторить" : "Retry") : ru ? "Обновить" : "Refresh"}
          </Button>
        </div>
        {loading && !removing && <p role="status">{ru ? "Подсчитываем размер файлов…" : "Calculating file sizes…"}</p>}
        {!report && !loading && (
          <p role="alert">{ru ? "Не удалось проверить хранилище." : "Could not read storage usage."}</p>
        )}
        {report && c && (
          <>
            <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))] gap-4">
              <div>
                <dt className="text-sm text-muted-foreground">
                  {ru ? "Размер файлов библиотеки" : "Library file size"}
                </dt>
                <dd className="text-[26px] font-semibold tabular-nums">{size(report.totalBytes, ru)}</dd>
              </div>
              <div>
                <dt className="text-sm text-muted-foreground">{ru ? "Свободно на диске" : "Free disk space"}</dt>
                <dd className="text-[26px] font-semibold tabular-nums">{size(report.freeBytes, ru)}</dd>
              </div>
            </dl>
            <p className="ui-meta text-muted-foreground">
              {ru
                ? "Указан размер файлов, включая Чат в базе данных. Копии вне библиотеки не учитываются."
                : "File sizes include Chat in the database. Backups outside this library are excluded."}
            </p>
            {report.partial && (
              <p role="alert">
                {ru ? "Часть данных недоступна. Очистка отключена." : "Some data is unavailable. Cleanup is disabled."}
              </p>
            )}
            <div className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))] gap-6">
              <Breakdown
                ru={ru}
                title={ru ? "По типу данных" : "By data type"}
                rows={[
                  ["database", ru ? "База данных" : "Database", c.database],
                  ["media", ru ? "Медиа" : "Media", c.media],
                  ["backups", ru ? "Резервные копии" : "Backups", c.backups],
                  ["other", ru ? "Прочие файлы" : "Other files", c.other],
                ]}
              />
              <Breakdown
                ru={ru}
                title={ru ? "Медиа по пространствам" : "Media by workspace"}
                rows={[
                  ...report.workspaces.map(({ id, name, bytes }): [string, string, number | null] => [id, name, bytes]),
                  ["shared", ru ? "Общие файлы" : "Shared files", report.sharedBytes],
                  ["unassigned", ru ? "Без привязки" : "Unassigned", report.unassignedBytes],
                ]}
              />
            </div>
          </>
        )}
      </div>
      <div className="grid min-w-0 gap-2 border-t pt-4">
        <h3>{ru ? "Неиспользуемые файлы" : "Unused files"}</h3>
        <p className="ui-meta text-muted-foreground">
          {ru
            ? "Анализ учитывает историю и Корзину. Файлы без сохранённой контрольной суммы остаются на диске. Новые файлы можно проверить после перезапуска."
            : "Analysis includes history and Trash. Files without a saved checksum stay on disk. Check new files after restarting Plumb."}
        </p>
        <div role="status" className="text-sm">
          {cleanupStatus()}
        </div>
        {error && <p role="alert">{error}</p>}
        <div className="flex flex-wrap gap-2">
          <Button
            ref={analyze}
            variant="outline"
            disabled={disabled || !report || report.partial}
            onClick={() => {
              setResult(undefined);
              setError("");
              void read(true);
            }}
          >
            {ru ? "Анализировать" : "Analyze"}
          </Button>
          {token && (
            <Button ref={remove} variant="destructive" disabled={disabled} onClick={() => void cleanup()}>
              {ru ? "Проверить и удалить…" : "Verify and remove…"}
            </Button>
          )}
        </div>
      </div>
    </>
  );
}
