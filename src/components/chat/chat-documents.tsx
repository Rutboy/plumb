import { useEffect, useRef, useState } from "react";
import { Download, FileAudio, FileDown, FileVideo } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { editorText as t, getLanguage } from "@/i18n";
import type { ChatDocumentDTO } from "@/lib/client/ai-chat";
import { chatRequest } from "@/platform";
import { ChatDocumentCard, type DocumentCardState } from "./chat-document-card";
import { ChatDocumentStrip } from "./chat-document-strip";
import type { ChatController } from "./use-chat-controller";
import { useChatFileSpeech } from "./chat-file-speech";
import styles from "./chat-documents.module.css";

function documentSize(bytes: number) {
  const units = getLanguage() === "ru" ? ["Б", "КБ", "МБ"] : ["B", "KB", "MB"];
  const i = bytes < 1024 ? 0 : bytes < 1048576 ? 1 : 2;
  return (bytes / 1024 ** i).toLocaleString(getLanguage(), { maximumFractionDigits: 1 }) + " " + units[i];
}
function problem(row: ChatDocumentDTO) {
  switch (row.errorCode) {
    case "ENCODING":
      return t("Нужен UTF-8 или UTF-16 с BOM.");
    case "LIMIT":
      return t("Файл превышает лимит обработки.");
    case "NO_TEXT":
      return t("Нет текстового слоя.");
    case "ENCRYPTED":
      return t("Документ защищён паролем.");
    case "INTERRUPTED":
      return t("Подготовка прервана.");
    case "TIMEOUT":
      return t("Истекло время подготовки файла.");
    case "SANDBOX":
      return t("Защищённая обработка недоступна.");
    case "MEDIA":
      return t("Не удалось прочитать звуковую дорожку.");
    default:
      return t("Файл повреждён или не поддерживается.");
  }
}
function documentIcon(row: ChatDocumentDTO) {
  return row.media ? (["MP4", "MOV"].includes(row.format) ? FileVideo : FileAudio) : undefined;
}
export function documentState(row: ChatDocumentDTO): DocumentCardState {
  return row.status === "PROCESSING" ? "processing" : row.status === "READY" ? "done" : "error";
}
export function documentDescription(row: ChatDocumentDTO, historical = false) {
  return (
    row.format +
    " · " +
    (historical
      ? documentSize(row.byteSize)
      : row.status === "READY"
        ? t("Готов")
        : row.status === "PROCESSING"
          ? t("Обработка…")
          : problem(row))
  );
}
type DocumentDetailsProps = {
  document: ChatDocumentDTO | null;
  conversationId?: string;
  onClose: () => void;
  opener?: { current: HTMLElement | null };
  onRemove?: () => void;
  onRetry?: () => void;
  retryLabel?: string;
  mode?: "draft" | "sent";
  openSpeechSettings?: () => void;
};

export function ChatDocumentDetails(props: DocumentDetailsProps) {
  const identity = JSON.stringify([props.conversationId, props.document?.id, props.document?.version]);
  return <DocumentDetails key={identity} {...props} />;
}

function DocumentDetails({
  document: row,
  conversationId,
  onClose,
  opener,
  onRemove,
  onRetry,
  retryLabel,
  mode,
  openSpeechSettings,
}: DocumentDetailsProps) {
  const download = useRef<AbortController | null>(null);
  const [downloadState, setDownloadState] = useState<{ id: string; pending: boolean; error: string | null }>({
    id: "",
    pending: false,
    error: null,
  });
  useEffect(() => {
    const request = download;
    return () => request.current?.abort();
  }, [row?.id]);
  const downloading = downloadState.id === row?.id && downloadState.pending;
  async function downloadOriginal() {
    if (!row || !conversationId || downloading) return;
    const controller = new AbortController();
    download.current?.abort();
    download.current = controller;
    setDownloadState({ id: row.id, pending: true, error: null });
    try {
      await chatRequest({ kind: "files", id: conversationId, action: { operation: "download", file: row.id } });
    } catch {
      if (!controller.signal.aborted)
        setDownloadState({
          id: row.id,
          pending: false,
          error: t("Не удалось скачать оригинал. Проверьте папку и повторите попытку."),
        });
      return;
    }
    if (!controller.signal.aborted) setDownloadState({ id: row.id, pending: false, error: null });
  }
  const historical = mode ? mode === "sent" : Boolean(conversationId && !onRemove);
  const canTranscribe = row?.media && row.status === "READY" && !row.generated && (!historical || row.canDownload);
  const speech = useChatFileSpeech(canTranscribe ? row : null, conversationId ?? null);
  return (
    <Dialog
      open={Boolean(row)}
      onOpenChange={(open) => {
        if (!open) {
          download.current?.abort();
          setDownloadState({ id: "", pending: false, error: null });
          onClose();
        }
      }}
    >
      <DialogContent
        className={styles.dialog}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          opener?.current?.focus({ preventScroll: true });
        }}
      >
        <DialogHeader>
          <DialogTitle>{row && row.media ? t("Сведения о файле") : t("Сведения о документе")}</DialogTitle>
          <DialogDescription>
            {row && row.media ? t("Файл") : t("Документ")}{" "}
            {historical ? t("в этом диалоге") : t("к следующему сообщению")}
          </DialogDescription>
        </DialogHeader>
        {row && (
          <div className={styles.facts}>
            <p className={`font-medium ${styles.name}`}>{row.name}</p>
            <p className="text-muted-foreground">
              {row.format} · {documentSize(row.byteSize)} ·{" "}
              {historical
                ? t("Отправлен")
                : row.status === "FAILED"
                  ? t("Ошибка")
                  : documentDescription(row).split(" · ").slice(1).join(" · ")}
            </p>
            {row.status === "FAILED" && (
              <p role="alert" className="text-destructive">
                {problem(row)}
              </p>
            )}
            {downloadState.id === row.id && downloadState.error && (
              <p role="alert" className="text-destructive">
                {downloadState.error}
              </p>
            )}
            {historical && !canTranscribe && (
              <p>
                {row.canDownload
                  ? t("Оригинал можно скачать. Для работы с содержимым задайте вопрос в этом диалоге.")
                  : t("Документ сейчас недоступен. Попробуйте открыть его позднее.")}
              </p>
            )}
            {!historical && row.status === "FAILED" && (
              <p>{t("Сообщение не будет отправлено, пока проблема не решена или файл не удалён.")}</p>
            )}
            {canTranscribe && openSpeechSettings && speech.body(openSpeechSettings)}
          </div>
        )}
        <DialogFooter>
          {row &&
            (historical ? (
              <Button
                variant={canTranscribe ? "outline" : "default"}
                disabled={!row.canDownload || downloading}
                onClick={() => void downloadOriginal()}
              >
                <Download aria-hidden="true" />
                {downloading ? t("Скачиваем…") : t("Скачать оригинал")}
              </Button>
            ) : (
              <>
                {onRemove && (
                  <Button variant="outline" onClick={onRemove}>
                    {["PENDING_UPLOAD", "UPLOADING", "PROCESSING"].includes(row.status)
                      ? t("Отменить и удалить")
                      : t("Удалить файл")}
                  </Button>
                )}
                {row.status === "FAILED" && onRetry && ["INTERRUPTED", "SANDBOX"].includes(row.errorCode ?? "") && (
                  <Button onClick={onRetry}>
                    {retryLabel ?? (row.errorCode === "DELETE_FAILED" ? t("Повторить удаление") : t("Повторить"))}
                  </Button>
                )}
              </>
            ))}
          {canTranscribe && speech.actions}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
export function ChatSentDocuments({
  documents,
  conversationId,
  openSpeechSettings,
}: {
  documents: ChatDocumentDTO[];
  conversationId?: string;
  openSpeechSettings?: () => void;
}) {
  const [selected, setSelected] = useState<ChatDocumentDTO | null>(null),
    opener = useRef<HTMLElement | null>(null),
    revision = useRef(0);
  useEffect(
    () => () => {
      revision.current++;
    },
    [],
  );
  async function open(row: ChatDocumentDTO) {
    opener.current = document.activeElement as HTMLElement;
    const request = ++revision.current;
    setSelected({ ...row, canDownload: false });
    if (!conversationId) return;
    try {
      const live = await chatRequest({
        kind: "files",
        id: conversationId,
        action: { operation: "check", file: row.id },
      });
      if (revision.current === request) setSelected(live);
    } catch {
      if (revision.current === request) setSelected({ ...row, canDownload: false });
    }
  }
  return (
    <>
      <div className={styles.sent} aria-label={t("Документы сообщения")}>
        {documents.map((row) => (
          <ChatDocumentCard
            key={row.id}
            name={row.name}
            format={row.format}
            state="done"
            icon={documentIcon(row)}
            description={documentDescription(row, true)}
            onOpen={() => void open(row)}
          />
        ))}
      </div>
      <ChatDocumentDetails
        document={selected}
        conversationId={conversationId}
        mode="sent"
        openSpeechSettings={openSpeechSettings}
        opener={opener}
        onClose={() => {
          revision.current++;
          setSelected(null);
        }}
      />
    </>
  );
}
/** Output files use the approved attachment surface and download directly;
 * authorization still happens afresh at the existing binary endpoint. */
export function ChatGeneratedDocuments({
  documents,
  conversationId,
}: {
  documents: ChatDocumentDTO[];
  conversationId?: string;
}) {
  const [state, setState] = useState<{ id: string; pending: boolean; error: string | null }>({
    id: "",
    pending: false,
    error: null,
  });
  const download = useRef<AbortController | null>(null);
  useEffect(() => () => download.current?.abort(), []);
  async function open(row: ChatDocumentDTO) {
    if ((download.current && !download.current.signal.aborted) || !conversationId) return;
    const controller = new AbortController();
    download.current = controller;
    setState({ id: row.id, pending: true, error: null });
    try {
      if (!row.canDownload) throw new Error(t("Файл сейчас недоступен. Попробуйте скачать его позднее."));
      await chatRequest({ kind: "files", id: conversationId, action: { operation: "download", file: row.id } });
      if (!controller.signal.aborted) setState({ id: row.id, pending: false, error: null });
    } catch {
      if (!controller.signal.aborted)
        setState({ id: row.id, pending: false, error: t("Не удалось скачать файл. Повторите попытку.") });
    } finally {
      if (download.current === controller) download.current = null;
    }
  }
  return (
    <div className="grid gap-2">
      <div className={`${styles.sent} ${styles.outputs}`} aria-label={t("Файлы ответа")}>
        {documents.map((row) => (
          <ChatDocumentCard
            key={row.id}
            name={row.name}
            format={row.format}
            state={state.id === row.id && state.pending ? "processing" : "done"}
            icon={FileDown}
            description={
              state.id === row.id && state.pending
                ? t("Скачиваем…")
                : `${row.format} · ${documentSize(row.byteSize)} · ${t("Скачать")}`
            }
            openLabel={`${t("Скачать файл")}: ${row.name}`}
            onOpen={() => void open(row)}
          />
        ))}
      </div>
      {state.error && (
        <p role="alert" className="text-destructive">
          {state.error}
        </p>
      )}
    </div>
  );
}

export function DraftDocuments({
  chat,
  add,
}: {
  chat: ChatController;
  add: React.RefObject<HTMLButtonElement | null>;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const docs = chat.documents;
  const row = docs.documents.find((d) => d.id === selected) ?? null;
  const locked = chat.busy || docs.pending;
  function remove(id: string) {
    if (locked) return;
    const trigger = add.current;
    void docs.remove(id).then(() =>
      requestAnimationFrame(() => {
        if (trigger?.isConnected && (document.activeElement === document.body || trigger === document.activeElement))
          trigger.focus({ preventScroll: true });
      }),
    );
    setSelected(null);
    opener.current = add.current;
    add.current?.focus({ preventScroll: true });
  }
  return (
    <div className={styles.strip}>
      <ChatDocumentStrip label={t("Вложения к сообщению") + " · " + docs.documents.length}>
        {docs.documents.map((d) => (
          <ChatDocumentCard
            key={d.id}
            name={d.name}
            format={d.format}
            state={documentState(d)}
            icon={documentIcon(d)}
            description={documentDescription(d)}
            errorDescription={d.status === "FAILED" ? problem(d) : undefined}
            onOpen={() => {
              opener.current = document.activeElement as HTMLElement;
              setSelected(d.id);
            }}
            removeDisabled={locked}
            onRemove={() => remove(d.id)}
          />
        ))}
      </ChatDocumentStrip>
      <ChatDocumentDetails
        document={row}
        conversationId={chat.conversationId || undefined}
        opener={opener}
        mode="draft"
        openSpeechSettings={() => chat.openAISettings("speech")}
        onClose={() => setSelected(null)}
        onRemove={locked || !row ? undefined : () => remove(row.id)}
        onRetry={
          locked || !row
            ? undefined
            : () => {
                setSelected(null);
                void docs.retry(row.id);
              }
        }
      />
    </div>
  );
}
