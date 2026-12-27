import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { editorText as t } from "@/i18n";
import { local, uuid } from "@/platform";
import type { CalendarJob, ImportDestination, CalendarRequest } from "@/model";
import { useJournalController } from "@/components/journal/shared/journal-controller";

export function subscriptionProblem(code?: string | null) {
  switch (code) {
    case "credentials":
      return t("Ссылка недоступна в системном хранилище. Проверьте доступ и укажите ссылку заново.");
    case "access":
      return t("Календарь недоступен. Проверьте права доступа или измените ссылку.");
    case "network":
    case "timeout":
      return t("Не удалось загрузить календарь. Проверьте подключение к интернету.");
    case "retry":
      return t("Сервис временно ограничил запросы. Попробуйте позже.");
    case "limit":
      return t("Размер календаря превышает 5 МБ.");
    case "invalid":
      return t("Укажите ссылку HTTPS или webcal без логина, пароля и фрагмента.");
    case "local":
      return t("Встречи изменились во время синхронизации. Plumb повторит попытку.");
    case "conflict":
      return t("Календарь уже подключён или изменился.");
    default:
      return t("Не удалось прочитать календарь. Скопируйте ссылку iCal из настроек экспорта.");
  }
}

export function useCalendarImportJob(zone: string, onClose: () => void, subscription: boolean) {
  const { activeSpace, reload } = useJournalController();
  const workspace = activeSpace.id;
  const [job, setJob] = useState<CalendarJob | null>(null);
  const [busy, setBusy] = useState(true);
  const [problem, setProblem] = useState("");
  const [filename, setFilename] = useState("");
  const alive = useRef(true);
  const pending = useRef<CalendarRequest | null>(null);
  const running = useRef(false);
  const request = (command: CalendarRequest) => local.calendarJob(workspace, command);
  const error = t("Не удалось подготовить календарь");
  const report = (message: string) => {
    setProblem(message);
    setBusy(false);
    running.current = false;
  };
  const completed = useRef<string | null>(null);

  // Continue a confirmed request even if the dialog has been dismissed.
  async function advance(current: CalendarJob | null) {
    if (current?.state === "parsing" || current?.state === "queued") {
      setJob(current);
      const command = { kind: current.state === "parsing" ? "prepare" : "publish", id: current.id } as const;
      pending.current = command;
      current = await request(command);
      if (!current) throw Error();
    }
    if (current?.state === "completed") {
      pending.current = { kind: "status", id: current.id };
      if (completed.current === current.id) return;
      completed.current = current.id;
      try {
        await reload();
      } catch (e) {
        completed.current = null;
        throw e;
      }
      const partial = current.result && (current.result.conflicts || current.result.invalidCount);
      if (!partial || !alive.current) {
        if (partial)
          toast(
            t("Календарь импортирован с пропусками.") +
              " " +
              t("Пропущено:") +
              " " +
              (current.result!.conflicts + current.result!.invalidCount),
          );
        await request({ kind: "dismiss", id: current.id }).catch(() => {});
        if (alive.current) onClose();
        return;
      }
    }
    pending.current = null;
    setJob(current);
    if (current?.state === "failed")
      setProblem(
        current.subscription
          ? subscriptionProblem(current.problem)
          : error + ". " + t("Проверьте файл .ics или выберите другой."),
      );
    if (current?.state === "cancelled" && alive.current) onClose();
    setBusy(false);
    running.current = false;
  }

  async function run(command: CalendarRequest) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setProblem("");
    pending.current = command;
    try {
      const current = await request(command);
      if (!current && command.kind !== "status") throw Error();
      await advance(current);
    } catch (cause) {
      if (command.kind === "subscribe" && (cause === "invalid" || cause === "conflict")) {
        pending.current = null;
        report(subscriptionProblem(cause));
        return;
      }
      try {
        const status = await request({ kind: "status", id: command.id });
        if (command.kind === "subscribe" && status) {
          await advance(status);
          return;
        }
        if (status?.state === "ready" && command.kind === "confirm") {
          await advance(status);
          report(t("Не удалось проверить календарь."));
          return;
        }
        if (
          status &&
          (status.state === "completed" ||
            status.state === "cancelled" ||
            (status.state === "queued" && command.kind === "confirm") ||
            (status.state === "ready" && command.kind === "prepare"))
        ) {
          await advance(status);
          return;
        }
      } catch {
        /* Retry the same ID and exact destination. */
      }
      report(t("Не удалось проверить результат операции"));
    }
  }
  useEffect(() => {
    alive.current = true;
    void run({ kind: "status" });
    return () => {
      alive.current = false;
    };
  }, []);
  async function choose(file?: File, ticket?: string) {
    if (running.current) return;
    const limit = 32 * 1024 * 1024;
    if (file && !file.name.toLowerCase().endsWith(".ics")) return report(t("Выберите файл .ics."));
    if (file && !file.size) return report(t("Файл пуст."));
    if (file && file.size > limit) return report(t("Размер файла превышает 32 МБ."));
    const id = uuid();
    running.current = true;
    setBusy(true);
    setProblem("");
    setFilename(file?.name ?? "");
    try {
      const payload = file
        ? {
            kind: "stage" as const,
            id,
            filename: file.name,
            body: new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()),
            zone,
          }
        : null;
      pending.current = payload;
      const current = payload ? await request(payload) : await local.readCalendar(workspace, id, zone, ticket);
      await advance(current);
    } catch (cause) {
      try {
        const status = await request({ kind: "status", id });
        if (status) {
          await advance(status);
          return;
        }
      } catch {
        pending.current ??= { kind: "status", id };
      }
      if (cause === "invalid" || cause === "too_large") pending.current = null;
      report(
        cause === "too_large" ? t("Размер файла превышает 32 МБ.") : error + ". " + t("Выберите непустой файл .ics."),
      );
    }
  }
  useEffect(() => {
    if ((job?.subscription ?? subscription) || busy || (job && job.state !== "failed")) return;
    const listen = local.onDrop((drop) => {
      if (document.elementFromPoint(drop.x, drop.y)?.closest("[data-calendar-import]"))
        void choose(undefined, drop.ticket);
    });
    return () => {
      void listen.then((stop) => stop());
    };
  }, [busy, job, zone, subscription]);
  async function cancel() {
    if (!job) return;
    pending.current = { kind: "cancel", id: job.id };
    try {
      await advance(await request(pending.current));
    } catch {
      report(t("Не удалось проверить результат операции"));
    }
  }
  function close() {
    if (job?.state === "completed") void request({ kind: "dismiss", id: job.id }).catch(() => {});
    onClose();
  }
  return {
    job,
    busy,
    problem,
    filename,
    choose,
    subscribe: (url: string, target?: string) => void run({ kind: "subscribe", id: uuid(), url, zone, target }),
    clearProblem: () => setProblem(""),
    close,
    cancel,
    retry:
      problem && pending.current
        ? () => {
            if (pending.current) void run(pending.current);
          }
        : undefined,
    confirm: (destination: ImportDestination) => {
      if (job?.state === "ready") void run({ kind: "confirm", id: job.id, destination });
    },
  };
}
