import { useEffect, useRef, useState } from "react";
import { Copy } from "lucide-react";
import { aiPlatform } from "@/platform";
import { editorText as t } from "@/i18n";
import { confirmAction } from "@/confirm-action";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { SpeechAccessOffer } from "@/components/ai/access-offer";
import { aiMessage } from "@/lib/client/editor-ai";
import type { SpeechFileCommand, SpeechSettings } from "@/lib/ai/types";
import {
  speechAccessError,
  speechProviderName,
  speechSettingsChanged,
  transcriptionMessage,
} from "@/lib/client/speech";
import type { AudioJob } from "@/lib/editor/kakdela-editor";
import type { ChatDocumentDTO } from "@/lib/client/ai-chat";

const active = (job: AudioJob | null | undefined) => job?.status === "queued" || job?.status === "sending";

export function useChatFileSpeech(row: ChatDocumentDTO | null, owner: string | null) {
  const [job, setJob] = useState<AudioJob | null>();
  const [settings, setSettings] = useState<SpeechSettings>();
  const [offer, showOffer] = useState<SpeechSettings>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [revision, refresh] = useState(0);
  const current = useRef(0);
  const acting = useRef(false);
  const opener = useRef<HTMLElement | null>(null);
  const id = row?.id;
  const version = row?.version;
  const errorMessage = (cause: unknown, local: boolean) =>
    transcriptionMessage(cause, local) || aiMessage(cause).message || t("Подключите провайдера транскрибации.");

  useEffect(() => {
    current.current++;
    acting.current = false;
    return () => {
      current.current++;
    };
  }, [owner, id, version]);

  useEffect(() => {
    if (!id || !version) return;
    let live = true;
    let request = 0;
    const load = () => {
      const ticket = ++request;
      setSettings(undefined);
      void aiPlatform.speechSettings().then(
        (result) => {
          if (live && request === ticket) setSettings(result);
        },
        () => {
          if (live && request === ticket) setError(t("Не удалось загрузить настройки транскрибации."));
        },
      );
    };
    load();
    window.addEventListener(speechSettingsChanged, load);
    return () => {
      live = false;
      window.removeEventListener(speechSettingsChanged, load);
    };
  }, [id, version, revision]);

  useEffect(() => {
    if (!id || !version || busy) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      if (!id || !version) return;
      try {
        const next = await aiPlatform.speechFile({ id, owner, version, action: "read" });
        if (!live || acting.current) return;
        setJob(next);
        if (active(next)) timer = setTimeout(read, 700);
      } catch {
        if (live && !acting.current) setError(t("Не удалось прочитать состояние расшифровки."));
      }
    }
    void read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [id, version, owner, busy, revision]);

  async function run(action: SpeechFileCommand["action"]) {
    if (!id || !version || acting.current) return;
    const ticket = current.current;
    acting.current = true;
    setBusy(true);
    setError("");
    setCopied(false);
    showOffer(undefined);
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    let profile: SpeechSettings | undefined;
    const local = job?.provider === "TINYASR" || (!job && settings?.provider === "TINYASR");
    try {
      if (action === "start" || action === "resume") {
        profile = await aiPlatform.speechSettings();
        if (ticket !== current.current) return;
        setSettings(profile);
        if (!profile.provider || !profile.ready) {
          showOffer(profile);
          return;
        }
        // The visible provider is part of the user's authorization to send audio.
        if (settings?.provider !== profile.provider) throw Error("CHANGED");
      }
      const repeat = action === "resume" && job?.status === "uncertain" && !local;
      if (
        repeat &&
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
          t(
            local
              ? "Сохранённые этапы будут удалены. Исходная запись останется."
              : "Сохранённые этапы будут удалены. Новая обработка может потребовать оплаты.",
          ),
        ))
      )
        return;
      if (ticket !== current.current) return;
      const next = await aiPlatform.speechFile({
        id,
        owner,
        version,
        action,
        run: job?.run,
        acceptRepeatSpend: repeat,
        expectedProvider: profile?.provider ?? undefined,
      });
      if (ticket === current.current) setJob(next);
    } catch (cause) {
      if (ticket === current.current) {
        if (profile && speechAccessError(cause)) showOffer(profile);
        setError(errorMessage(cause, local));
      }
    } finally {
      if (ticket === current.current) {
        acting.current = false;
        setBusy(false);
      }
    }
  }

  return {
    actions: (
      <>
        {active(job) ? (
          <Button variant="outline" type="button" disabled={busy} onClick={() => void run("cancel")}>
            {t("Отменить")}
          </Button>
        ) : job && ["paused", "uncertain", "failed"].includes(job.status) ? (
          <>
            {job.status !== "uncertain" && (
              <Button variant="ghost" type="button" disabled={busy} onClick={() => void run("reset")}>
                {t("Сбросить")}
              </Button>
            )}
            <Button type="button" disabled={busy || !settings} onClick={() => void run("resume")}>
              {t("Продолжить расшифровку")}
            </Button>
          </>
        ) : (
          job === null && (
            <Button type="button" disabled={busy || !settings} onClick={() => void run("start")}>
              {t(row && ["MP4", "MOV"].includes(row.format) ? "Расшифровать аудиодорожку" : "Расшифровать аудио")}
            </Button>
          )
        )}
      </>
    ),
    body(openSettings: () => void) {
      const isLocal = job?.provider === "TINYASR";
      const provider = settings?.provider;
      return (
        <div className="grid min-w-0 gap-2">
          {(!job || job.status === "paused" || job.status === "failed" || job.status === "uncertain") &&
            provider &&
            provider !== "TINYASR" && (
              <p className="text-sm text-muted-foreground">
                {speechProviderName(provider)} ·{" "}
                {t("При транскрибации аудио отправляется выбранному провайдеру. Действуют его тарифы.")}
              </p>
            )}
          {offer && (
            <SpeechAccessOffer
              settings={offer}
              onOpenSettings={openSettings}
              onDismiss={() => {
                showOffer(undefined);
                opener.current?.focus({ preventScroll: true });
              }}
            />
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          {error && (job === undefined || !settings) && (
            <Button
              className="justify-self-start"
              variant="outline"
              type="button"
              onClick={() => {
                setError("");
                refresh((value) => value + 1);
              }}
            >
              {t("Повторить")}
            </Button>
          )}
          {active(job) && job && (
            <div role="status" className="flex items-center gap-2 text-sm">
              <Spinner aria-hidden /> {t(isLocal ? "Расшифровываем на этом устройстве…" : "Расшифровываем аудио…")}
              {job.total > 0 && (
                <span>
                  {job.completed} / {job.total}
                </span>
              )}
            </div>
          )}
          {job?.status === "uncertain" && !isLocal && (
            <p role="alert">{t("Провайдер мог списать средства. Повторный запрос может привести к новым расходам.")}</p>
          )}
          {job?.status === "failed" && job.error && (
            <p role="alert" className="text-sm text-destructive">
              {errorMessage(job.error, isLocal)}
            </p>
          )}
          {job?.status === "paused" && (
            <p role="status">
              {t("Расшифровка приостановлена.")}{" "}
              {job.total > 0 && `${t("Сохранено этапов")} ${job.completed} / ${job.total}`}
            </p>
          )}
          {job?.result && (
            <>
              <h3 className="ui-section-title">{t(job.status === "done" ? "Расшифровка" : "Частичная расшифровка")}</h3>
              <div
                role="region"
                aria-label={t("Текст расшифровки")}
                tabIndex={0}
                className="max-h-48 overflow-auto rounded-lg border bg-muted p-3 whitespace-pre-wrap select-text"
              >
                {job.result}
              </div>
              <Button
                variant="ghost"
                type="button"
                className="justify-self-start"
                onClick={() => {
                  if (!job.result) return;
                  void navigator.clipboard.writeText(job.result).then(
                    () => setCopied(true),
                    () => setError(t("Не удалось скопировать. Выделите текст и скопируйте его вручную.")),
                  );
                }}
              >
                <Copy aria-hidden /> {t("Скопировать")}
              </Button>
              {copied && (
                <span role="status" className="ui-meta text-muted-foreground">
                  {t("Текст скопирован")}
                </span>
              )}
            </>
          )}
        </div>
      );
    },
  };
}
