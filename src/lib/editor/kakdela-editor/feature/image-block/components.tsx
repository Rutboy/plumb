import { editorText } from "@/i18n";
/* eslint-disable @next/next/no-img-element -- editor images use user/proxy URLs and preserve native load/error semantics. */
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  type SyntheticEvent,
} from "react";
import clsx from "clsx";
import { toast } from "sonner";
import { createTapTracker } from "@/lib/ui/pointer-tap";
import { attachmentUrl } from "@/platform";
import { ImageActions } from "./controls";
import { PhotoEditor } from "./photo-editor";
import { PhotoEditorError } from "./photo-source";
import type { ImageOperation } from "./operations";
import { registerImageUploadNavigation } from "../../image-upload-navigation";
import { notifyImageUploadInterrupted } from "./upload-feedback";

import { EditorIcon } from "../../utils/icon";
import type { ImageBlockViewConfig, InlineImageViewConfig } from "./config";
import { IMAGE_DATA_TYPE } from "./schema";
import { downloadImage } from "./download";

type ImageInputProps = {
  src?: string;
  readonly: boolean;
  setLink: (link: string) => void;
  imageIcon?: string;
  uploadButton?: string;
  confirmButton?: string;
  uploadPlaceholderText?: string;
  className?: string;
  onUpload: (file: File) => Promise<string>;
  onFilesUpload?: (files: File[]) => boolean;
  backgroundUpload?: boolean;
  onImageLoadError?: (event: Event) => void | Promise<void>;
};

export function ImageInput({
  src,
  readonly,
  setLink,
  imageIcon,
  uploadButton,
  confirmButton,
  uploadPlaceholderText,
  className,
  onUpload,
  onFilesUpload,
  backgroundUpload,
  onImageLoadError,
}: ImageInputProps) {
  const [focused, setFocused] = useState(false);
  const [currentLink, setCurrentLink] = useState(src ?? "");
  const [preview, setPreview] = useState<{ link: string; url: string }>();
  const linkInput = useRef<HTMLInputElement>(null);
  const linkId = useId();
  const fileInputId = useId();
  const pendingUploads = useRef(new Set<symbol>());

  useLayoutEffect(() => {
    const pending = pendingUploads.current;
    const owner = linkInput.current?.ownerDocument.defaultView;
    const unregister = owner
      ? registerImageUploadNavigation(owner, {
          pending: () => pending.size > 0,
          canContinue: () => Boolean(backgroundUpload),
          cancel: () => pending.clear(),
        })
      : () => {};
    return () => {
      if (pending.size && !backgroundUpload) notifyImageUploadInterrupted();
      pending.clear();
      unregister();
    };
  }, [backgroundUpload]);
  useLayoutEffect(() => {
    if (readonly && pendingUploads.current.size) {
      pendingUploads.current.clear();
      notifyImageUploadInterrupted();
    }
  }, [readonly]);

  useEffect(() => {
    let active = true;
    const link = currentLink.trim();
    if (link) {
      void attachmentUrl(link, "image")
        .then((url) => {
          if (active && url) setPreview({ link, url });
        })
        .catch(() => undefined);
    }
    return () => {
      active = false;
    };
  }, [currentLink]);

  async function confirm() {
    const link = linkInput.current?.value.trim();
    if (!link || readonly) return;
    const url = await attachmentUrl(link, "image").catch(() => "");
    const input = linkInput.current;
    if (!input || input.disabled || input.value.trim() !== link) return;
    if (url) setLink(link);
    else toast.error(editorText("Сначала добавьте изображение с устройства."));
  }
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void confirm();
    }
  };
  const onUploadFile = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = "";
    const file = files[0];
    if (!file || readonly) return;
    if (onFilesUpload?.(files)) return;
    const token = Symbol("image picker upload");
    pendingUploads.current.add(token);
    onUpload(file)
      .then((url) => {
        if (!pendingUploads.current.delete(token)) return;
        if (!url) return;
        setCurrentLink(url);
        setLink(url);
      })
      .catch((error) => {
        if (!pendingUploads.current.delete(token)) return;
        console.error("An error occurred while uploading image", error);
      });
  };

  return (
    <div className={clsx("image-edit", className)}>
      <EditorIcon icon={imageIcon} className="image-icon" />
      <div className={clsx("link-importer", focused && "focus")}>
        <input
          id={`milkdown-image-link-${linkId}`}
          ref={linkInput}
          draggable
          onDragStart={(event: DragEvent<HTMLInputElement>) => {
            event.preventDefault();
            event.stopPropagation();
          }}
          disabled={readonly}
          aria-label={editorText("Вставьте ссылку")}
          className="link-input-area"
          value={currentLink}
          onInput={(event: FormEvent<HTMLInputElement>) => {
            setCurrentLink(event.currentTarget.value);
          }}
          onKeyDown={onKeyDown}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
        />
        {!currentLink && (
          <div className="placeholder">
            <input
              disabled={readonly}
              className="hidden"
              id={`milkdown-image-upload-${fileInputId}`}
              type="file"
              multiple={Boolean(onFilesUpload)}
              accept="image/*"
              onChange={onUploadFile}
            />
            <label className="uploader" htmlFor={`milkdown-image-upload-${fileInputId}`}>
              <EditorIcon icon={uploadButton} />
            </label>
            <span className="text" onClick={() => linkInput.current?.focus()}>
              {uploadPlaceholderText}
            </span>
          </div>
        )}
      </div>
      {currentLink && (
        <>
          {preview?.link === currentLink.trim() && (
            <div className="image-preview">
              <img
                src={preview.url}
                alt=""
                onError={(event: SyntheticEvent<HTMLImageElement>) => {
                  void Promise.resolve(onImageLoadError?.(event.nativeEvent)).catch(() => {});
                }}
              />
            </div>
          )}
          <div className="confirm" onClick={() => void confirm()}>
            <EditorIcon icon={confirmButton} />
          </div>
        </>
      )}
    </div>
  );
}

export type ImageBlockProps = {
  src?: string;
  /** Managed Markdown reference. Only the img element uses the resolved asset URL. */
  documentSrc?: string;
  caption?: string;
  alt?: string;
  displayWidth?: number | null;
  selected?: boolean;
  readonly: boolean;
  config: ImageBlockViewConfig;
  setAttr: (attr: "src" | "caption" | "displayWidth", value: string | number | null) => void;
  select(): void;
  columnWidth(): number;
  beginOperation(): ImageOperation | null;
  uploadFiles?(files: File[]): boolean;
  backgroundUpload?: boolean;
};

// Block and inline views share one terminal failure state per URL. Stop a
// stalled load by unmounting the img. Never edit the Markdown reference.
function usePreview(src?: string) {
  const [failed, setFailed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useLayoutEffect(() => {
    setFailed(false);
    if (src !== "") timer.current = setTimeout(() => setFailed(true), 30_000);
    return () => clearTimeout(timer.current);
  }, [src]);
  return {
    unavailable: failed || src === "",
    async onLoad(event: SyntheticEvent<HTMLImageElement>) {
      const current = timer.current;
      const image = event.currentTarget;
      try {
        // Chromium can fire load and resolve decode() for a PNG whose IDAT
        // cannot produce pixels. Probe the loaded surface, never fetch a copy.
        if (typeof createImageBitmap === "function") {
          const pixel = await createImageBitmap(image, 0, 0, 1, 1);
          pixel.close();
        } else {
          await image.decode();
        }
      } catch {
        if (timer.current === current && image.isConnected) setFailed(true);
      } finally {
        clearTimeout(current);
      }
    },
    onError: () => {
      clearTimeout(timer.current);
      setFailed(true);
    },
  };
}

function Unavailable({ src }: { src?: string }) {
  const [saving, setSaving] = useState(false);
  async function save() {
    if (!src || saving) return;
    setSaving(true);
    try {
      await downloadImage(src, AbortSignal.timeout(60_000));
    } catch {
      toast.error(editorText("Не удалось скачать изображение."));
    } finally {
      setSaving(false);
    }
  }
  return (
    <span className="image-block-feedback text-muted-foreground" role="status">
      {editorText("Предпросмотр изображения недоступен.")}
      {src?.startsWith("/api/images/") && (
        <>
          {" "}
          <button className="text-primary underline" type="button" disabled={saving} onClick={save}>
            {editorText("Скачать")}
          </button>
        </>
      )}
    </span>
  );
}

export function ImageBlock(props: ImageBlockProps) {
  const preview = usePreview(props.src);
  if (props.documentSrc || props.src) {
    if (preview.unavailable) return <Unavailable src={props.documentSrc} />;
    if (!props.src) return null;
    return <ImageViewer key={props.readonly ? "readonly" : "editable"} {...props} src={props.src} preview={preview} />;
  }
  return (
    <ImageInput
      src={props.src}
      readonly={props.readonly}
      setLink={(link) => props.setAttr("src", link)}
      imageIcon={props.config.imageIcon}
      uploadButton={props.config.uploadButton}
      confirmButton={props.config.confirmButton}
      uploadPlaceholderText={props.config.uploadPlaceholderText}
      onUpload={props.config.onUpload}
      onFilesUpload={props.uploadFiles}
      backgroundUpload={props.backgroundUpload}
      onImageLoadError={props.config.onImageLoadError}
    />
  );
}

function ImageViewer({
  preview,
  src,
  documentSrc = src,
  caption = "",
  alt = "",
  displayWidth = null,
  selected,
  readonly,
  config,
  setAttr,
  select,
  columnWidth,
  beginOperation,
}: ImageBlockProps & { src: string; preview: ReturnType<typeof usePreview> }) {
  const imageRef = useRef<HTMLImageElement>(null);
  const captionInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const operation = useRef<ImageOperation | null>(null);
  const downloadController = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const uploadInFlight = useRef(false);
  const description = alt || caption;
  const [showCaption, setShowCaption] = useState(Boolean(description.length));
  const [actionsOpen, setActionsOpen] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tap = useRef(createTapTracker());
  const touchPress = useRef(false);
  const captionId = useId();

  useLayoutEffect(() => {
    const owner = imageRef.current?.ownerDocument.defaultView;
    if (!busy || !owner) return;
    return registerImageUploadNavigation(owner, {
      pending: () => mounted.current && Boolean(operation.current?.current()),
      canContinue: () => operation.current?.background ?? false,
      cancel: () => {
        operation.current?.cancel();
        operation.current = null;
      },
    });
  }, [busy]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      downloadController.current?.abort();
      const pending = operation.current;
      if (uploadInFlight.current && pending && !pending.background) notifyImageUploadInterrupted();
      // NodeView teardown can run inside a ProseMirror view update/destroy.
      queueMicrotask(() =>
        queueMicrotask(() => {
          if (!pending?.detached()) pending?.cancel();
        }),
      );
    };
  }, []);
  useEffect(() => {
    const input = fileInput.current;
    const cancel = () => {
      operation.current?.cancel();
      operation.current = null;
    };
    input?.addEventListener("cancel", cancel);
    return () => input?.removeEventListener("cancel", cancel);
  }, [readonly]);
  useLayoutEffect(() => {
    const input = captionInput.current;
    if (input && input.value !== description) input.value = description;
  }, [description]);

  const activate = () => {
    if (readonly) return;
    select();
    if (config.mobile) {
      setActionsOpen(true);
      // Leave the text keyboard without moving the note to the focused image.
      imageRef.current?.focus({ preventScroll: true });
    }
  };
  const startOperation = () => {
    operation.current?.cancel();
    operation.current = beginOperation();
    setError(null);
    return operation.current;
  };
  const upload = async (file: File) => {
    const current = operation.current;
    if (!current?.current())
      throw new PhotoEditorError(editorText("Изображение изменено или удалено. Откройте его заново."));
    setBusy(true);
    uploadInFlight.current = true;
    try {
      const nextSource = current.upload
        ? await current.upload(file, config.captureUpload?.() ?? config.onUpload)
        : await config.onUpload(file);
      if (!mounted.current) return;
      if (!nextSource)
        throw new PhotoEditorError(
          editorText("Не удалось загрузить изображение. Проверьте подключение и свободное место, затем повторите."),
        );
      if (!current.commit(nextSource))
        throw new PhotoEditorError(editorText("Изображение изменено или удалено. Результат не добавлен в заметку."));
      operation.current = null;
    } finally {
      uploadInFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const revealCaption = () => {
    setShowCaption(true);
    requestAnimationFrame(() => captionInput.current?.focus());
  };
  const download = async () => {
    if (downloadController.current) return;
    const controller = new AbortController();
    downloadController.current = controller;
    setDownloading(true);
    const timeout = setTimeout(() => controller.abort(), 60_000);
    try {
      await downloadImage(documentSrc, controller.signal);
    } catch (cause) {
      if (mounted.current)
        toast.error(
          controller.signal.aborted
            ? editorText("Не удалось скачать изображение. Проверьте подключение и попробуйте ещё раз.")
            : cause instanceof Error
              ? cause.message
              : editorText("Не удалось скачать изображение."),
        );
    } finally {
      clearTimeout(timeout);
      downloadController.current = null;
      if (mounted.current) setDownloading(false);
    }
  };

  return (
    <>
      <div className="image-wrapper" contentEditable={false}>
        <img
          ref={imageRef}
          data-type={IMAGE_DATA_TYPE}
          src={src}
          alt={description}
          style={{ width: displayWidth ? `${displayWidth}px` : undefined, height: "auto", maxWidth: "100%" }}
          tabIndex={readonly ? undefined : 0}
          role={readonly ? undefined : "button"}
          aria-label={readonly ? undefined : `${editorText("Действия с изображением")}${alt ? `: ${alt}` : ""}`}
          onPointerDown={(event) => {
            touchPress.current = event.pointerType !== "mouse";
            tap.current.start(event);
          }}
          onPointerMove={(event) => tap.current.move(event)}
          onPointerCancel={() => tap.current.cancel()}
          onPointerUp={(event) => {
            if (tap.current.finish(event) && event.pointerType !== "mouse") activate();
          }}
          onClick={(event) => {
            if (event.detail === 0 || !touchPress.current) activate();
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              activate();
            }
          }}
          onLoad={preview.onLoad}
          onError={(event) => {
            preview.onError();
            void Promise.resolve(config.onImageLoadError?.(event.nativeEvent)).catch(() => {});
          }}
        />
        {!readonly && !config.mobile && (
          <>
            <div className="image-resize-handle" data-side="left" aria-hidden="true" />
            <div className="image-resize-handle" data-side="right" aria-hidden="true" />
          </>
        )}
      </div>
      {!readonly && selected && (!config.mobile || actionsOpen) && !editing && (
        <ImageActions
          anchor={imageRef}
          onDismiss={config.mobile ? () => setActionsOpen(false) : undefined}
          busy={busy}
          width={displayWidth}
          columnWidth={columnWidth}
          resize={(width) => setAttr("displayWidth", width)}
          edit={() => {
            if (startOperation()) setEditing(documentSrc);
          }}
          replace={() => {
            if (startOperation()) fileInput.current?.click();
          }}
          caption={revealCaption}
          download={() => {
            void download();
          }}
          downloading={downloading}
        />
      )}
      {(showCaption || description) && (
        <input
          ref={captionInput}
          id={`milkdown-image-caption-${captionId}`}
          className="caption-input"
          aria-label={editorText("Подпись к изображению")}
          placeholder={config.captionPlaceholderText}
          readOnly={readonly}
          defaultValue={description}
          onFocus={() => {
            if (config.mobile) setActionsOpen(false);
          }}
          onDragStart={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
          onInput={(event) => setAttr("caption", event.currentTarget.value)}
        />
      )}
      {!readonly && (
        <input
          ref={fileInput}
          type="file"
          accept="image/*"
          className="hidden"
          aria-label={editorText("Новое изображение")}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file)
              void upload(file)
                .catch((cause: unknown) => {
                  if (mounted.current)
                    setError(cause instanceof Error ? cause.message : editorText("Не удалось заменить изображение."));
                })
                .finally(() => {
                  operation.current?.cancel();
                  operation.current = null;
                });
          }}
        />
      )}
      {busy && (
        <p className="image-block-feedback" role="status">
          {editorText("Сохраняем изображение…")}
        </p>
      )}
      {error && (
        <p className="image-block-feedback text-destructive" role="alert">
          {error}
        </p>
      )}
      {!readonly && editing && (
        <PhotoEditor
          src={editing}
          mobile={Boolean(config.mobile)}
          onSave={upload}
          onClose={() => {
            setEditing(null);
            operation.current?.cancel();
            operation.current = null;
            requestAnimationFrame(() => imageRef.current?.focus());
          }}
        />
      )}
    </>
  );
}

type InlineImageProps = {
  documentSrc?: string;
  backgroundUpload?: boolean;
  src?: string;
  alt?: string;
  title?: string;
  readonly: boolean;
  config: InlineImageViewConfig;
  setAttr: (attr: "src", value: string) => void;
};

export function InlineImage({
  documentSrc,
  src,
  alt,
  title,
  readonly,
  config,
  setAttr,
  backgroundUpload,
}: InlineImageProps) {
  const preview = usePreview(src);
  if ((documentSrc || src) && preview.unavailable) return <Unavailable src={documentSrc} />;
  if (documentSrc && !src) return null;
  if (!src) {
    return (
      <ImageInput
        key={src ?? ""}
        src={src}
        readonly={readonly}
        setLink={(link) => setAttr("src", link)}
        imageIcon={config.imageIcon}
        uploadButton={config.uploadButton}
        confirmButton={config.confirmButton}
        uploadPlaceholderText={config.uploadPlaceholderText}
        onUpload={config.onUpload}
        backgroundUpload={backgroundUpload}
        className="empty-image-inline"
      />
    );
  }
  return (
    <img onLoad={preview.onLoad} onError={preview.onError} className="image-inline" src={src} alt={alt} title={title} />
  );
}
