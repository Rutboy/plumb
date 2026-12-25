import { useState, useRef, useEffect } from "react";
import { ChevronDown, Copy, FileText, Replace, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from "@/components/ui/collapsible";
import { confirmAction } from "@/confirm-action";
import { editorText as t } from "@/i18n";
import { parseManagedAudioHref } from "@/lib/audio/markdown";
import { aiMessage } from "@/lib/client/editor-ai";
import type { AudioHost, AudioJob, AudioJobs, AudioCommand } from "./types";

type Props = {
  host: AudioHost;
  src: string;
  occurrence: string | null;
  ensureOccurrence(): string | null;
  replace(text: string): boolean;
  editable: boolean;
  canEdit(): boolean;
};
const active = (job?: AudioJob | null) => job?.status === "queued" || job?.status === "sending";
const errorMessage = (error: unknown) => aiMessage(error).message || t("Подключите провайдера в настройках ИИ.");

// The host owns the durable queue. Unmount stops observation only.
export function AudioControls({ host, src, occurrence, ensureOccurrence, replace, editable, canEdit }: Props) {
  const asset = parseManagedAudioHref(src)?.assetId;
  const [jobs, update] = useState<AudioJobs>();
  const [open, setOpen] = useState(false);
  const [show, setShow] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const acting = useRef(false);
  const attempted = useRef<string | null>(null);
  const [refresh, check] = useState(0);
  useEffect(() => {
    if (!asset) return;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    async function read() {
      if (!asset || stopped) return;
      if (acting.current) {
        timer = setTimeout(read, 500);
        return;
      }
      const seq = ++generation.current;
      try {
        const target = { asset, occurrence, note: host.noteId() };
        const state = await host.run({ target, action: "read", summary: false });
        if (stopped || seq !== generation.current) return;
        update(state);
        const summary = state.summary;
        if (
          summary?.status === "ready" &&
          !summary.error &&
          editable &&
          occurrence &&
          attempted.current !== summary.id
        ) {
          const result = await host.apply(target, summary, false);
          if (stopped || seq !== generation.current) return;
          if (result === "recover") {
            attempted.current = summary.id;
            setShow(true);
            // A claim may already have rotated the ticket. Refresh once,
            // without treating the same result as another auto-apply request.
            const latest = await host.run({ target, action: "read", summary: true });
            if (!stopped && seq === generation.current) update(latest);
            return;
          }
          timer = setTimeout(read, result === "saved" ? 0 : 1000);
        } else if (active(state.transcript) || (active(summary) && state.transcript?.status === "done"))
          timer = setTimeout(read, 1200);
      } catch (e) {
        if (!stopped) setError(errorMessage(e));
      }
    }
    void read();
    function changed(event: Event) {
      if ((event as CustomEvent).detail === asset) check((v) => v + 1);
    }
    window.addEventListener("audio-job-changed", changed);
    return () => {
      stopped = true;
      clearTimeout(timer);
      window.removeEventListener("audio-job-changed", changed);
    };
  }, [host, asset, occurrence, editable, refresh]);

  const transcript = jobs?.transcript;
  const summary = jobs?.summary;
  const text = transcript?.result;
  const waiting = active(summary) && transcript?.status !== "done";
  const problem = [transcript, summary].find((j) => j && ["uncertain", "paused", "failed"].includes(j.status));
  async function run(action: AudioCommand["action"], isSummary: boolean, job?: AudioJob) {
    if (!asset || acting.current || !canEdit()) return;
    acting.current = true;
    generation.current++;
    setBusy(true);
    setError("");
    try {
      const acceptRepeatSpend = job?.status === "uncertain";
      if (
        acceptRepeatSpend &&
        !(await confirmAction(
          t("Повторить запрос?"),
          t("Повторить"),
          t("Провайдер мог списать средства. Повторный запрос может привести к новым расходам."),
        ))
      )
        return;
      if (
        action === "reset" &&
        !(await confirmAction(
          t("Сбросить задание?"),
          t("Сбросить"),
          t("Сохранённые этапы будут удалены. Новая обработка может потребовать оплаты."),
        ))
      )
        return;
      if (isSummary && !occurrence) await host.checkConnection();
      const id = isSummary ? ensureOccurrence() : occurrence;
      if (isSummary && !id) throw Error("CHANGED");
      const target = { asset, occurrence: id, note: host.noteId() };
      if (action === "claim" && job) {
        attempted.current = job.id;
        if ((await host.apply(target, job, true)) !== "saved")
          setError(t("Не удалось добавить сводку. Текст можно скопировать."));
      } else update(await host.run({ target, action, summary: isSummary, run: job?.run, acceptRepeatSpend }));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      acting.current = false;
      setBusy(false);
      window.dispatchEvent(new CustomEvent("audio-job-changed", { detail: asset }));
    }
  }
  if (!asset) return null;
  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(t("Текст скопирован"));
    } catch {
      setError(t("Не удалось скопировать. Выделите текст и скопируйте его вручную."));
    }
  };
  const progress = waiting || active(transcript) ? transcript : summary;
  const running = active(progress);
  const summaryButton = editable && (!summary || !!summary.result) && !problem && !running && (
    <Button
      type="button"
      variant="ghost"
      size="compact"
      className="kakdela-audio-summary"
      disabled={busy}
      onClick={() => void run("start", true, summary ?? undefined)}
    >
      <Sparkles aria-hidden />
      {summary ? t("Создать новую сводку") : t("Создать сводку")}
    </Button>
  );
  return (
    <>
      {error && (
        <div className="kakdela-audio-actions kakdela-audio-failure" role="alert">
          {error}
          <Button type="button" variant="link" size="compact" onClick={host.settings}>
            {t("Настройки ИИ")}
          </Button>
        </div>
      )}
      {running && progress && (
        <div className="kakdela-audio-actions" role="status">
          <span className="kakdela-audio-progress">
            <Spinner aria-hidden />
            <span>
              {progress === summary ? t("Создаём сводку…") : t("Расшифровываем аудио…")}{" "}
              {progress.total ? progress.completed + " / " + progress.total : progress.completed || ""}
            </span>
          </span>
          {editable && (
            <Button
              type="button"
              variant="ghost"
              size="compact"
              disabled={busy}
              onClick={() => void run("cancel", active(summary), active(summary) ? summary! : progress)}
            >
              {t("Отменить")}
            </Button>
          )}
        </div>
      )}
      {problem && !running && (
        <div className="kakdela-audio-actions kakdela-audio-recovery-actions" role="status">
          <span>
            {problem.status === "paused"
              ? t("Приостановлено")
              : problem.status === "uncertain"
                ? t("Провайдер мог списать средства. Повторный запрос может привести к новым расходам.")
                : errorMessage(problem.error)}
            {problem.status === "uncertain" && problem.error && " " + errorMessage(problem.error)}{" "}
            {problem.completed > 0 && [t("Сохранено этапов"), problem.completed].join(" ")}
          </span>
          {editable && (
            <>
              <Button
                type="button"
                variant="ghost"
                size="compact"
                disabled={busy}
                onClick={() => void run("resume", problem === summary, problem)}
              >
                {problem === summary ? t("Продолжить создание сводки") : t("Продолжить расшифровку")}
              </Button>
              {problem.status !== "uncertain" && (
                <Button
                  type="button"
                  variant="ghost"
                  size="compact"
                  disabled={busy}
                  onClick={() => void run("reset", problem === summary, problem)}
                >
                  {t("Сбросить")}
                </Button>
              )}
              <Button type="button" variant="link" size="compact" onClick={host.settings}>
                {t("Настройки ИИ")}
              </Button>
            </>
          )}
        </div>
      )}
      {text ? (
        <Collapsible open={open} onOpenChange={setOpen} className="kakdela-audio-result">
          <div className="kakdela-audio-actions">
            <CollapsibleTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="compact"
                aria-label={open ? t("Скрыть расшифровку") : t("Показать расшифровку")}
              >
                {transcript.status === "done" ? t("Расшифровка") : t("Частичная расшифровка")}
                <ChevronDown aria-hidden className="kakdela-audio-chevron" />
              </Button>
            </CollapsibleTrigger>
            {summaryButton}
          </div>
          <CollapsibleContent>
            <div className="kakdela-audio-transcript">
              <div
                className="kakdela-audio-transcript-text"
                role="region"
                aria-label={t("Текст расшифровки")}
                tabIndex={0}
              >
                {text}
              </div>
              <div className="kakdela-audio-transcript-actions">
                <Button type="button" variant="ghost" size="compact" onClick={() => void copy(text)}>
                  <Copy aria-hidden />
                  {t("Скопировать")}
                </Button>
                {editable && transcript.status === "done" && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="compact"
                    onClick={() => {
                      if (!canEdit() || !replace(text))
                        setError(t("Не удалось заменить блок. Текст можно скопировать."));
                    }}
                  >
                    <Replace aria-hidden />
                    {t("Заменить аудио текстом")}
                  </Button>
                )}
              </div>
            </div>
          </CollapsibleContent>
        </Collapsible>
      ) : (
        editable &&
        !transcript && (
          <div className="kakdela-audio-actions">
            <Button
              type="button"
              variant="ghost"
              size="compact"
              disabled={busy}
              onClick={() => void run("start", false)}
            >
              <FileText aria-hidden />
              {t("Расшифровать")}
            </Button>
            {summaryButton}
          </div>
        )
      )}
      {jobs?.previous?.map((result, index) => (
        <Collapsible key={index}>
          <CollapsibleTrigger asChild>
            <Button type="button" variant="ghost" size="compact">
              {t("Предыдущая сводка")} {index + 1}
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div className="kakdela-audio-transcript-text whitespace-pre-wrap" tabIndex={0}>
              {result}
            </div>
            <Button type="button" variant="ghost" size="compact" onClick={() => void copy(result)}>
              <Copy aria-hidden />
              {t("Скопировать")}
            </Button>
          </CollapsibleContent>
        </Collapsible>
      ))}
      {summary?.result && (
        <Collapsible open={show} onOpenChange={setShow}>
          <div className="kakdela-audio-actions">
            {summary.status === "ready" && <span role="status">{t("Сводка готова")}</span>}
            <CollapsibleTrigger asChild>
              <Button type="button" size="compact" variant="ghost">
                {show ? t("Скрыть сводку") : t("Показать сводку")}
              </Button>
            </CollapsibleTrigger>
          </div>
          <CollapsibleContent>
            <div className="kakdela-audio-transcript">
              <div className="kakdela-audio-transcript-text whitespace-pre-wrap" tabIndex={0}>
                {summary.result}
              </div>
              <div className="kakdela-audio-transcript-actions">
                <Button type="button" variant="ghost" size="compact" onClick={() => void copy(summary.result!)}>
                  <Copy aria-hidden />
                  {t("Скопировать")}
                </Button>
                {editable && summary.status === "ready" && summary.error !== "COPY_ONLY" && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="compact"
                    disabled={busy}
                    onClick={() => void run("claim", true, summary)}
                  >
                    {t("Добавить сводку")}
                  </Button>
                )}
              </div>
            </div>
          </CollapsibleContent>
        </Collapsible>
      )}
    </>
  );
}
