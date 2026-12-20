import { editorText } from "@/i18n";
import { $prose, $view } from "@milkdown/kit/utils";
import { Plugin } from "@milkdown/kit/prose/state";
import type { Editor } from "@milkdown/kit/core";
import type { Node as ProseMirrorNode } from "@milkdown/kit/prose/model";
import type { EditorView } from "@milkdown/kit/prose/view";
import { closeHistory } from "@milkdown/kit/prose/history";
import { createRoot } from "react-dom/client";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { CircleAlert, Download, Paperclip } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "sonner";
import { parseNoteFileName, type NoteFileResponse } from "@/lib/note-files/contract";
import { local } from "@/platform";
import { parseNoteFileHref } from "@/lib/note-files/markdown";
import { beginMediaTransfer, getNoteFileTransfer, type MediaTransfer, type MediaTransport } from "../../media-transfer";
import { kakDelaFeatureConfig } from "../../core/slice";
import { KakDelaFeature } from "../index";
import { noteFileRemarkPlugin, noteFileSchema } from "./schema";
import { imageFiles } from "../image-block/clipboard-paste";

export interface NoteFileConfig {
  captureUpload(): MediaTransport;
  canUpload(): boolean;
  confirmSave(): Promise<boolean>;
  cachedMetadata(): Promise<ReadonlyMap<string, NoteFileResponse>> | undefined;
  metadata(refresh?: boolean): Promise<ReadonlyMap<string, NoteFileResponse>>;
}

function startFileUpload(view: EditorView, position: number, file: File, config: NoteFileConfig) {
  const node = view.state.doc.nodeAt(position);
  if (!view.editable || node?.type.name !== "note-file" || node.attrs.src) return;
  if (!config.canUpload()) throw new Error(editorText("Загрузка файлов недоступна"));
  if (!parseNoteFileName(file.name)) throw new Error(editorText("Этот формат файла не поддерживается"));
  if (!file.size) throw new Error(editorText("Выберите непустой файл"));
  const uploadAnchor = node.attrs.uploadAnchor || crypto.randomUUID();
  if (!node.attrs.uploadAnchor)
    view.dispatch(
      view.state.tr.setNodeAttribute(position, "uploadAnchor", uploadAnchor).setMeta("addToHistory", false),
    );
  const transfer = beginMediaTransfer(view, {
    kind: "file",
    from: position,
    to: position + 1,
    src: "",
    occurrenceId: uploadAnchor,
  });
  if (!transfer) throw new Error(editorText("Не удалось начать загрузку для этой заметки"));
  try {
    void transfer.start([file], config.captureUpload());
  } catch (error) {
    transfer.cancel();
    throw error;
  }
  return transfer;
}

function FileCard({
  node,
  editable,
  start,
  findTransfer,
  config,
}: {
  node: ProseMirrorNode;
  editable: boolean;
  start(file: File): MediaTransfer | undefined;
  findTransfer(): MediaTransfer | undefined;
  config: NoteFileConfig;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const chooserRef = useRef<HTMLButtonElement>(null);
  const [chosenTransfer, setTransfer] = useState<MediaTransfer>();
  const [localError, setLocalError] = useState("");
  const [dragging, setDragging] = useState(false);
  const [resolvedFile, setFile] = useState<NoteFileResponse>();
  const [metadataError, setMetadataError] = useState(false);
  const [downloadError, setDownloadError] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [check, setCheck] = useState(0);
  const src = String(node.attrs.src);
  const id = parseNoteFileHref(src);
  const file = resolvedFile?.assetId === id ? resolvedFile : undefined;
  const localUpload = Boolean(node.attrs.uploadAnchor);
  const transfer = chosenTransfer ?? findTransfer();
  useSyncExternalStore(transfer?.subscribe ?? noSubscribe, () => transfer?.revision ?? 0);
  const state = transfer?.state;
  const filename = transfer?.files[0]?.name;
  const pendingBytes = transfer?.files[0]?.size;

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    const restoreFocus = () => chooserRef.current?.focus();
    input.addEventListener("cancel", restoreFocus);
    return () => input.removeEventListener("cancel", restoreFocus);
  }, [editable, src]);

  useEffect(() => {
    if (!id) return;
    let active = true;
    void (async () => {
      try {
        // A move, a copy and Redo can mount a new card for an already saved asset.
        const needsUploadConfirmation = localUpload && editable;
        let files = needsUploadConfirmation
          ? await (check === 0 ? config.cachedMetadata()?.catch(() => undefined) : undefined)
          : await config.metadata(localUpload || check > 0);
        if (!active) return;
        if (!files?.has(id) && editable && (await config.confirmSave()) && active) files = await config.metadata(true);
        if (!active) return;
        const confirmed = files?.get(id);
        setFile(confirmed);
        setMetadataError(!confirmed);
      } catch {
        if (active) setMetadataError(true);
      }
    })();
    return () => {
      active = false;
    };
  }, [check, config, editable, id, localUpload]);

  function choose(candidate: File | undefined) {
    if (!candidate) return;
    transfer?.cancel();
    setLocalError("");
    try {
      setTransfer(start(candidate));
    } catch (error) {
      setTransfer(undefined);
      setLocalError(error instanceof Error ? error.message : editorText("Не удалось загрузить файл"));
    }
  }

  async function download() {
    if (!file || downloading) return;
    setDownloading(true);
    setDownloadError(false);
    try {
      await local.exportAttachment(file.assetId);
    } catch {
      setDownloadError(true);
    } finally {
      setDownloading(false);
    }
  }

  const uploading = !src && state === "uploading";
  const failure = state === "failed" && transfer?.failure instanceof Error ? transfer.failure : undefined;
  const error = localError || failure?.message;
  const formatted = file && parseNoteFileName(file.name);
  const pendingText = editorText("Сохранение файла…");
  return (
    <div
      className="editor-note-file"
      data-ready={Boolean(file && !downloadError) || undefined}
      data-upload-error={Boolean(!src && error) || undefined}
      onDragOver={(event) => {
        if (!editable || src || uploading || !Array.from(event.dataTransfer.types).includes("Files")) return;
        event.preventDefault();
        event.stopPropagation();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => {
        if (
          !editable ||
          src ||
          uploading ||
          event.dataTransfer.files.length !== 1 ||
          imageFiles(event.dataTransfer.files).length
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        setDragging(false);
        choose(event.dataTransfer.files[0]);
      }}
    >
      <span className="editor-note-file-icon">
        <Paperclip size={16} aria-hidden />
      </span>
      <div className="editor-note-file-description">
        {file && formatted ? (
          <>
            <div className="editor-note-file-name ui-label" aria-label={file.name} title={file.name}>
              <span>{file.name.slice(0, -formatted.extension.length - 1)}</span>
              <span>{file.name.slice(-formatted.extension.length - 1)}</span>
            </div>
            <div className="ui-meta">
              {formatted.extension.toUpperCase()} · {formatBytes(file.byteSize)}
            </div>
            {downloadError && (
              <div className="ui-body text-destructive" role="alert">
                {editorText("Скачивание временно недоступно")}
              </div>
            )}
          </>
        ) : src ? (
          <span className="ui-label" role={metadataError ? "status" : undefined}>
            {metadataError ? editorText("Файл недоступен") : editorText("Проверяем вложение…")}
          </span>
        ) : (
          <>
            <span className="ui-label">
              {filename || (dragging ? editorText("Отпустите файл здесь") : editorText("Прикрепить файл"))}
            </span>
            {pendingBytes !== undefined && <div className="ui-meta">{formatBytes(pendingBytes)}</div>}
          </>
        )}
        {uploading && (
          <span role="status" className="editor-note-file-progress ui-meta">
            <Spinner aria-hidden />
            {pendingText}
          </span>
        )}
      </div>
      {!src && error && (
        <div className="editor-note-file-error ui-label" role="alert">
          <CircleAlert size={16} aria-hidden />
          <div>
            <div>{error}</div>
          </div>
        </div>
      )}
      <div className="editor-note-file-actions">
        {file && (
          <Button
            type="button"
            variant="outline"
            size={downloadError ? "compact" : "icon"}
            aria-label={downloadError ? undefined : editorText("Скачать")}
            title={downloadError ? undefined : editorText("Скачать")}
            disabled={downloading}
            onClick={() => void download()}
          >
            <Download aria-hidden />
            {downloadError && editorText("Повторить")}
          </Button>
        )}
        {src && metadataError && (
          <Button
            type="button"
            variant="outline"
            size="compact"
            onClick={() => {
              setMetadataError(false);
              setCheck((value) => value + 1);
            }}
          >
            {editorText("Повторить")}
          </Button>
        )}
        {editable && !src && (
          <>
            <input
              ref={inputRef}
              type="file"
              hidden
              aria-label={editorText("Выбрать файл")}
              onChange={(event) => {
                choose(event.currentTarget.files?.[0]);
                event.currentTarget.value = "";
              }}
            />
            {uploading ? (
              <Button type="button" variant="ghost" size="compact" onClick={() => transfer?.cancel()}>
                {editorText("Отменить")}
              </Button>
            ) : (
              !dragging && (
                <>
                  {failure && filename && (
                    <Button type="button" variant="ghost" size="compact" onClick={() => transfer?.retry()}>
                      {editorText("Повторить")}
                    </Button>
                  )}
                  <Button
                    ref={chooserRef}
                    type="button"
                    variant="outline"
                    size="compact"
                    onClick={() => inputRef.current?.click()}
                  >
                    {error ? editorText("Другой файл") : editorText("Выбрать файл")}
                  </Button>
                </>
              )
            )}
          </>
        )}
      </div>
    </div>
  );
}

const noSubscribe = () => () => undefined;
function formatBytes(bytes: number) {
  const number = new Intl.NumberFormat(document.documentElement.lang, { maximumFractionDigits: 1 });
  if (bytes < 1024) return `${number.format(bytes)} ${editorText("Б")}`;
  if (bytes < 1024 ** 2) return `${number.format(bytes / 1024)} ${editorText("КБ")}`;
  return `${number.format(bytes / 1024 ** 2)} ${editorText("МБ")}`;
}

export function installNoteFiles(editor: Editor, config: NoteFileConfig) {
  const views = new Set<() => void>();
  const refreshReadonly = $prose(
    () =>
      new Plugin({
        view(view) {
          let editable = view.editable;
          return {
            update() {
              if (editable !== view.editable) {
                editable = view.editable;
                views.forEach((render) => render());
              }
            },
          };
        },
      }),
  );
  const fileView = $view(noteFileSchema.node, () => (initial, view, getPos) => {
    const dom = view.dom.ownerDocument.createElement("div");
    dom.className = "editor-note-file-host";
    dom.contentEditable = "false";
    const root = createRoot(dom);
    let node = initial;
    const render = () => {
      const src = String(node.attrs.src);
      if (parseNoteFileHref(src)) dom.dataset.noteFilePrintLabel = String(node.attrs.label);
      else delete dom.dataset.noteFilePrintLabel;
      root.render(
        <FileCard
          key={src}
          node={node}
          editable={view.editable}
          config={config}
          findTransfer={() => getNoteFileTransfer(view, node.attrs.uploadAnchor)}
          start={(file) => {
            const position = getPos();
            return position === undefined ? undefined : startFileUpload(view, position, file, config);
          }}
        />,
      );
    };
    views.add(render);
    render();
    return {
      dom,
      update(next) {
        if (next.type !== node.type) return false;
        node = next;
        render();
        return true;
      },
      stopEvent(event) {
        const target = event.target;
        return target instanceof Element && Boolean(target.closest("button,input"));
      },
      ignoreMutation: () => true,
      destroy() {
        views.delete(render);
        queueMicrotask(() => root.unmount());
      },
    };
  });
  editor
    .config(kakDelaFeatureConfig(KakDelaFeature.NoteFile))
    .use([noteFileSchema, noteFileRemarkPlugin, fileView, refreshReadonly].flat());
}

export function insertNoteFiles(view: EditorView, candidates: File[], position: number, config?: NoteFileConfig) {
  if (!config?.canUpload() || !view.editable) return false;
  const supported = candidates.filter((file) => parseNoteFileName(file.name) && !imageFiles([file]).length);
  const type = view.state.schema.nodes["note-file"];
  if (!type || !supported.length) return false;
  const files = supported;
  const resolved = view.state.doc.resolve(position);
  const at = resolved.depth ? resolved.after(1) : resolved.pos;
  const blocks = files.map(() => type.create({ uploadAnchor: crypto.randomUUID() }));
  view.dispatch(closeHistory(view.state.tr.insert(at, blocks)));
  // The mapped linear range is stable; each atom holds one block position.
  files.forEach((file, index) => {
    try {
      startFileUpload(view, at + index, file, config);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : editorText("Не удалось загрузить файл"), {
        id: "note-file-upload",
      });
    }
  });
  return true;
}
