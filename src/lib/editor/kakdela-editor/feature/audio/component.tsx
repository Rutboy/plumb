import { AudioControls } from "./controls";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { AudioLines, Download, Mic, MoreHorizontal, Pause, Play, Square, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Slider } from "@/components/ui/slider";
import { Spinner } from "@/components/ui/spinner";
import { editorText, getLanguage } from "@/i18n";
import { attachmentId, attachmentUrl, local } from "@/platform";
import { toast } from "sonner";
import { MAX_RECORDING_SECONDS, type AudioBlockSession, type AudioBlockSnapshot } from "./types";

export function audioTime(seconds: number, hours = seconds >= 3600) {
  const safe = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const prefix = hours
    ? `${Math.floor(safe / 3600)
        .toString()
        .padStart(2, "0")}:`
    : "";
  return `${prefix}${Math.floor((hours ? safe % 3600 : safe) / 60)
    .toString()
    .padStart(2, "0")}:${(safe % 60).toString().padStart(2, "0")}`;
}

const playbackRates: readonly number[] = [0.5, 1, 1.5, 2];
const playbackRateLabel = (rate: number) => `${new Intl.NumberFormat(getLanguage()).format(rate)}×`;

function AudioMenu({
  src,
  editable,
  chooseFile,
  remove,
  clear,
}: {
  src?: string;
  editable: boolean;
  chooseFile(): void;
  remove(): void;
  clear(): void;
}) {
  const [downloading, setDownloading] = useState(false);
  const id = src ? attachmentId(src) : undefined;
  if (!src && !editable) return null;
  async function download() {
    if (!id || downloading) return;
    setDownloading(true);
    try {
      await local.exportAttachment(id);
    } catch {
      toast.error(editorText("Скачивание временно недоступно"));
    } finally {
      setDownloading(false);
    }
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-compact"
          className="kakdela-audio-more"
          aria-label={editorText("Действия с аудио")}
        >
          <MoreHorizontal aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-max max-w-[calc(100vw-2rem)]">
        {src && (
          <DropdownMenuItem
            disabled={!id || downloading}
            onSelect={() => void download()}
            aria-label={editorText("Скачать аудио")}
          >
            <Download aria-hidden />
            {editorText("Скачать")}
          </DropdownMenuItem>
        )}
        {src && editable && (
          <>
            <DropdownMenuItem onSelect={chooseFile}>
              <Upload aria-hidden />
              {editorText("Заменить файл")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={clear}>
              <AudioLines aria-hidden />
              {editorText("Убрать файл, оставить блок")}
            </DropdownMenuItem>
          </>
        )}
        {editable && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={remove}>
              <Trash2 aria-hidden />
              {editorText("Удалить блок")}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Recorder({
  state,
  editable,
  canEdit,
  session,
}: {
  state: AudioBlockSnapshot;
  editable: boolean;
  canEdit(): boolean;
  session: AudioBlockSession;
}) {
  return (
    <>
      <div className="kakdela-audio-recorder">
        <span className="kakdela-audio-recording-dot" data-paused={state.phase === "paused"} aria-hidden />
        <div className="kakdela-audio-intro">
          <output aria-label={editorText("Длительность записи")}>{audioTime(state.elapsed, true)}</output>
          <span className="kakdela-audio-hint">
            {editorText(state.phase === "paused" ? "На паузе" : "Идёт запись")}
          </span>
        </div>
        <div className="kakdela-audio-recorder-controls">
          {state.phase === "paused" ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={editorText("Продолжить запись")}
              disabled={!editable}
              onClick={() => {
                if (canEdit()) session.resume();
              }}
            >
              <Mic aria-hidden />
            </Button>
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={editorText("Приостановить запись")}
              onClick={() => session.pause()}
            >
              <Pause aria-hidden />
            </Button>
          )}
          <Button type="button" aria-label={editorText("Завершить запись")} onClick={() => session.finish()}>
            <Square aria-hidden />
            {editorText("Завершить")}
          </Button>
        </div>
      </div>
      {state.elapsed >= MAX_RECORDING_SECONDS - 5 * 60 && (
        <p className="kakdela-audio-notice kakdela-audio-hint" role="status">
          {editorText("На 03:00:00 запись завершится и сохранится автоматически.")}
        </p>
      )}
    </>
  );
}

function UploadFailure({
  state,
  editable,
  canEdit,
  session,
  chooseFile,
}: {
  state: AudioBlockSnapshot;
  editable: boolean;
  canEdit(): boolean;
  session: AudioBlockSession;
  chooseFile(): void;
}) {
  return (
    <div className="kakdela-audio-actions kakdela-audio-failure" role="alert">
      <span>{state.error || editorText("Не удалось загрузить аудио")}</span>
      {editable && (
        <Button
          type="button"
          variant="ghost"
          size="compact"
          disabled={state.downloadingDraft}
          onClick={() => {
            if (canEdit()) void session.retryUpload();
          }}
        >
          {editorText("Повторить")}
        </Button>
      )}
      {editable && (
        <Button type="button" variant="ghost" size="compact" disabled={state.downloadingDraft} onClick={chooseFile}>
          {editorText("Выбрать другой файл")}
        </Button>
      )}
      {session.downloadDraft && state.canDownloadDraft && (
        <Button
          type="button"
          variant="ghost"
          size="compact"
          aria-disabled={state.downloadingDraft || undefined}
          onClick={() => void session.downloadDraft?.()}
        >
          <Download aria-hidden />
          {editorText("Скачать запись")}
        </Button>
      )}
    </div>
  );
}

function AudioPlayer({
  src,
  label,
  editable,
  chooseFile,
  remove,
  clear,
}: {
  src: string;
  label: string;
  editable: boolean;
  chooseFile(): void;
  remove(): void;
  clear(): void;
}) {
  const audio = useRef<HTMLAudioElement>(null);
  const [url, setUrl] = useState("");
  const [playing, setPlaying] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [playbackError, setPlaybackError] = useState(false);
  useEffect(() => {
    let active = true;
    void attachmentUrl(src, "audio").then(
      (value) => {
        if (active) {
          setUrl(value);
          setPlaybackError(!value);
        }
      },
      () => {
        if (active) setPlaybackError(true);
      },
    );
    return () => {
      active = false;
    };
  }, [src]);

  function changeRate() {
    const rate = playbackRates[(playbackRates.indexOf(playbackRate) + 1) % playbackRates.length]!;
    if (audio.current) audio.current.playbackRate = rate;
    setPlaybackRate(rate);
  }
  return (
    <>
      {url && (
        <audio
          ref={audio}
          src={url}
          aria-label={label || editorText("Аудиозапись")}
          preload="metadata"
          onLoadedMetadata={(event) => {
            event.currentTarget.playbackRate = playbackRate;
            setDuration(event.currentTarget.duration);
            setPlaybackError(false);
          }}
          onDurationChange={(event) => setDuration(event.currentTarget.duration)}
          onTimeUpdate={(event) => setElapsed(event.currentTarget.currentTime)}
          onPlay={() => {
            setPlaying(true);
            setPlaybackError(false);
          }}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
          onError={() => setPlaybackError(true)}
        />
      )}
      <div className="kakdela-audio-player">
        <Button
          type="button"
          size="icon"
          disabled={!url}
          aria-label={editorText(playing ? "Приостановить воспроизведение" : "Воспроизвести аудио")}
          onClick={() => {
            if (playing) audio.current?.pause();
            else void audio.current?.play().catch(() => setPlaybackError(true));
          }}
        >
          {playing ? <Pause aria-hidden /> : <Play aria-hidden />}
        </Button>
        <div className="kakdela-audio-timeline">
          <Slider
            aria-label={editorText("Позиция воспроизведения")}
            min={0}
            max={Number.isFinite(duration) && duration > 0 ? duration : 1}
            step={0.1}
            value={[elapsed]}
            disabled={!Number.isFinite(duration) || duration <= 0}
            onValueChange={([value]) => {
              if (value === undefined) return;
              if (audio.current) audio.current.currentTime = value;
              setElapsed(value);
            }}
          />
          <span className="kakdela-audio-time">
            <span>{audioTime(elapsed, duration >= 3600)}</span>
            <span className="kakdela-audio-time-separator" aria-hidden>
              {" "}
              /{" "}
            </span>
            <span>{audioTime(duration)}</span>
          </span>
        </div>
        <Button
          type="button"
          variant="outline"
          size="compact"
          className="kakdela-audio-speed"
          aria-label={editorText("Скорость воспроизведения: {rate}. Изменить скорость").replace(
            "{rate}",
            playbackRateLabel(playbackRate),
          )}
          onClick={changeRate}
        >
          {playbackRateLabel(playbackRate)}
        </Button>
        <AudioMenu src={src} editable={editable} chooseFile={chooseFile} remove={remove} clear={clear} />
      </div>
      {playbackError && (
        <p className="kakdela-audio-notice kakdela-audio-error" role="alert">
          {editorText("Не удалось воспроизвести аудио. Попробуйте скачать запись.")}
        </p>
      )}
    </>
  );
}

export function AudioBlock({
  jobs,
  occurrence,
  ensureOccurrence,
  replaceTranscript,
  session,
  label,
  remove,
  clear,
  editable,
  canEdit,
}: {
  jobs?: import("./types").AudioHost;
  occurrence?: string;
  ensureOccurrence?(): string | null;
  replaceTranscript?(text: string): boolean;
  session: AudioBlockSession;
  label: string;
  editable: boolean;
  canEdit(): boolean;
  remove(): void;
  clear(): void;
}) {
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const recording = state.phase === "recording" || state.phase === "paused";
  const importing = state.phase === "importing";
  const busy = importing || state.phase === "uploading" || state.phase === "requesting";
  const block = useRef<HTMLElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const upload = useRef<HTMLButtonElement>(null);
  const lastControl = useRef<HTMLElement>(null);
  const pickerFocus = useRef(false);
  const cancelFocused = useRef(false);
  useLayoutEffect(() => {
    const element = block.current;
    if (!element) return;
    const { activeElement, body } = element.ownerDocument;
    if (importing) {
      if (pickerFocus.current && (activeElement === body || element.contains(activeElement))) cancel.current?.focus();
      pickerFocus.current = false;
    } else if (cancelFocused.current) {
      cancelFocused.current = false;
      if (activeElement === body) {
        (upload.current ?? element.querySelector<HTMLElement>(".kakdela-audio-more"))?.focus();
      }
    }
  }, [importing]);

  useLayoutEffect(() => {
    const element = block.current;
    const control = lastControl.current;
    if (
      busy ||
      !element ||
      !control ||
      control.isConnected ||
      element.ownerDocument.activeElement !== element.ownerDocument.body
    )
      return;
    (element.querySelector<HTMLButtonElement>("button:not(:disabled)") ?? element).focus({ preventScroll: true });
  }, [busy, state.phase]);

  const chooseFile = () => {
    if (!canEdit()) return;
    pickerFocus.current = true;
    void session.pick().finally(() => {
      pickerFocus.current = false;
    });
  };
  const removeBlock = () => {
    if (canEdit() && session.confirmDiscard?.(remove) !== false) remove();
  };
  const clearReference = () => {
    if (canEdit() && session.confirmDiscard?.(clear) !== false) clear();
  };
  return (
    <section
      ref={block}
      className="kakdela-audio"
      tabIndex={-1}
      onFocusCapture={(event) => {
        lastControl.current = event.target;
      }}
      aria-label={label || editorText("Аудиоблок")}
      data-phase={state.phase}
      onDragOver={(event) => {
        if (!state.src && editable && event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        // Explorer and Finder drops enter through the native one-use ticket.
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      {!state.src && !busy && !recording && (
        <>
          <div className="kakdela-audio-empty">
            <div className="kakdela-audio-heading">
              <AudioLines aria-hidden />
              <div className="kakdela-audio-intro">
                <strong>{editorText("Аудио")}</strong>
                <span className="kakdela-audio-hint">{editorText("Запись до 3 часов · аудио или видео")}</span>
              </div>
            </div>
            {state.phase !== "upload-error" && editable && (
              <div className="kakdela-audio-empty-actions">
                <Button
                  type="button"
                  variant="outline"
                  size="compact"
                  aria-label={editorText("Начать запись")}
                  onClick={() => {
                    if (canEdit()) void session.record();
                  }}
                >
                  <Mic aria-hidden />
                  {editorText("Записать")}
                </Button>
                <Button ref={upload} type="button" variant="ghost" size="compact" onClick={chooseFile}>
                  <Upload aria-hidden />
                  {editorText("Загрузить")}
                </Button>
              </div>
            )}
            <AudioMenu editable={editable} chooseFile={chooseFile} remove={removeBlock} clear={clearReference} />
          </div>
          {state.phase !== "upload-error" && !editable && (
            <div className="kakdela-audio-notice kakdela-audio-hint">{editorText("Аудио не добавлено")}</div>
          )}
        </>
      )}
      {importing && (
        <div className="kakdela-audio-status flex-wrap">
          <Spinner aria-hidden />
          <span className="flex-1" role="status">
            {editorText("Импортируем аудио…")}
          </span>
          <Button
            ref={cancel}
            type="button"
            variant="ghost"
            size="compact"
            onFocus={() => {
              cancelFocused.current = true;
            }}
            onClick={() => session.cancelImport()}
          >
            {editorText("Отменить импорт")}
          </Button>
        </div>
      )}
      {busy && !importing && (
        <div className="kakdela-audio-status" role="status">
          <Spinner aria-hidden />
          <div className="kakdela-audio-intro">
            <span>{editorText(state.phase === "requesting" ? "Подключаем микрофон…" : "Сохраняем аудио…")}</span>
            <span className="kakdela-audio-hint">
              {editorText(
                state.phase === "requesting"
                  ? "Разрешите доступ к микрофону"
                  : "Запись появится здесь после сохранения",
              )}
            </span>
          </div>
        </div>
      )}
      {recording && <Recorder state={state} editable={editable} canEdit={canEdit} session={session} />}
      {state.src && !busy && !recording && (
        <AudioPlayer
          key={"player:" + state.src}
          src={state.src}
          label={label}
          editable={editable}
          chooseFile={chooseFile}
          remove={removeBlock}
          clear={clearReference}
        />
      )}
      {jobs && state.phase === "ready" && state.src && ensureOccurrence && replaceTranscript && (
        <AudioControls
          key={"jobs:" + state.src}
          host={jobs}
          src={state.src}
          occurrence={occurrence || null}
          ensureOccurrence={ensureOccurrence}
          replace={replaceTranscript}
          editable={editable}
          canEdit={canEdit}
        />
      )}
      {state.phase === "upload-error" ? (
        <UploadFailure state={state} editable={editable} canEdit={canEdit} session={session} chooseFile={chooseFile} />
      ) : (
        state.error && (
          <p className="kakdela-audio-notice kakdela-audio-error" role="alert">
            {state.error}
          </p>
        )
      )}
    </section>
  );
}
