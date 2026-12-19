import { editorText } from "@/i18n";
import { useEffect, useRef, useState } from "react";
import type Cropper from "cropperjs";
import {
  TrianglesCenterlineDashedHorizontal,
  TrianglesCenterlineDashedVertical,
  RotateCcw,
  RotateCw,
  Undo2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { loadPhotoSource, PhotoEditorError } from "./photo-source";
import {
  transformPhoto,
  resizePhotoViewport,
  photoCropBounds,
  photoRectInside,
  fitPhotoRect,
  type PhotoRect,
} from "./photo-transform";

const template = `<cropper-canvas background>
  <cropper-image scalable></cropper-image>
  <cropper-shade></cropper-shade>
  <cropper-selection movable resizable precise>
    <cropper-grid bordered covered></cropper-grid>
    <cropper-handle action="move" plain></cropper-handle>
    <cropper-handle action="n-resize"></cropper-handle><cropper-handle action="e-resize"></cropper-handle>
    <cropper-handle action="s-resize"></cropper-handle><cropper-handle action="w-resize"></cropper-handle>
    <cropper-handle action="ne-resize"></cropper-handle><cropper-handle action="nw-resize"></cropper-handle>
    <cropper-handle action="se-resize"></cropper-handle><cropper-handle action="sw-resize"></cropper-handle>
  </cropper-selection>
</cropper-canvas>`;

const aspects = ["free", "original", "1:1", "4:3", "3:4", "16:9"] as const;
type Aspect = (typeof aspects)[number];
type Props = { src: string; mobile: boolean; onClose(): void; onSave(file: File): Promise<void> };

export function PhotoEditor({ src, mobile, onClose, onSave }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const cropper = useRef<Cropper | null>(null);
  const sourceSize = useRef({ width: 0, height: 0 });
  const initial = useRef<{
    matrix: number[];
    x: number;
    y: number;
    width: number;
    height: number;
    ratio: number;
  } | null>(null);
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [aspect, setAspect] = useState<Aspect>("free");
  const savingRef = useRef(false);
  const alive = useRef(true);
  const changingImage = useRef(false);

  useEffect(() => {
    alive.current = true;
    const controller = new AbortController();
    const deadline = window.setTimeout(() => controller.abort(), 30_000);
    let objectURL: string | undefined;
    let instance: Cropper | undefined;
    let observer: ResizeObserver | undefined;
    void (async () => {
      // Neither Cropper nor the binary is loaded until the editor is opened.
      const [{ default: CropperClass }, blob] = await Promise.all([
        import("cropperjs"),
        loadPhotoSource(src, controller.signal),
      ]);
      if (!alive.current || !host.current) return;
      controller.signal.throwIfAborted();
      objectURL = URL.createObjectURL(blob);
      const source = new Image();
      source.alt = editorText("Предпросмотр изображения");
      source.src = objectURL;
      instance = new CropperClass(source, { container: host.current, template });
      cropper.current = instance;
      const image = instance.getCropperImage()!;
      const native = await image.$ready();
      if (!alive.current) return;
      controller.signal.throwIfAborted();
      if (native.naturalWidth * native.naturalHeight > 32_000_000)
        throw new PhotoEditorError(editorText("Для редактирования нужен файл с разрешением до 32 Мп."));
      sourceSize.current = { width: native.naturalWidth, height: native.naturalHeight };
      // Allow only the initial programmatic centring to translate the image.
      image.translatable = true;
      image.$center("contain");
      image.translatable = false;
      await image.$nextTick();
      const surface = instance.getCropperCanvas()!;
      const bounds = photoCropBounds(image.$getTransform(), sourceSize.current, {
        width: surface.clientWidth,
        height: surface.clientHeight,
      });
      const selection = instance.getCropperSelection()!;
      selection.addEventListener("change", (event) => {
        const next = (event as CustomEvent<PhotoRect>).detail;
        const surface = instance!.getCropperCanvas()!;
        if (
          !photoRectInside(
            next,
            photoCropBounds(image.$getTransform(), sourceSize.current, {
              width: surface.clientWidth,
              height: surface.clientHeight,
            }),
          )
        )
          event.preventDefault();
      });
      image.addEventListener("transform", (event) => {
        if (changingImage.current) return;
        const matrix = (event as CustomEvent<{ matrix: number[] }>).detail.matrix;
        const surface = instance!.getCropperCanvas()!;
        // Native pinch/wheel and zoom buttons cannot uncover pixels under the frame.
        if (
          !photoRectInside(
            selection,
            photoCropBounds(matrix, sourceSize.current, { width: surface.clientWidth, height: surface.clientHeight }),
          )
        )
          event.preventDefault();
      });
      const { x, y } = bounds;
      selection.$change(x, y, bounds.width, bounds.height);
      initial.current = {
        matrix: image.$getTransform(),
        x,
        y,
        width: bounds.width,
        height: bounds.height,
        ratio: native.naturalWidth / native.naturalHeight,
      };
      let previous = {
        width: instance.getCropperCanvas()!.clientWidth,
        height: instance.getCropperCanvas()!.clientHeight,
      };
      observer = new ResizeObserver(() => {
        const surface = instance?.getCropperCanvas();
        if (!surface || !initial.current) return;
        const nextSize = { width: surface.clientWidth, height: surface.clientHeight };
        if (
          !nextSize.width ||
          !nextSize.height ||
          (nextSize.width === previous.width && nextSize.height === previous.height)
        )
          return;
        const next = resizePhotoViewport(image.$getTransform(), sourceSize.current, selection, previous, nextSize);
        const reset = resizePhotoViewport(
          initial.current.matrix,
          sourceSize.current,
          initial.current,
          previous,
          nextSize,
        );
        initial.current = { ...initial.current, ...reset.rect, matrix: reset.matrix };
        changingImage.current = true;
        try {
          image.$setTransform(next.matrix);
          const frame = fitPhotoRect(
            next.rect,
            photoCropBounds(image.$getTransform(), sourceSize.current, nextSize),
            selection.aspectRatio,
          );
          selection.$change(frame.x, frame.y, frame.width, frame.height);
        } finally {
          changingImage.current = false;
        }
        previous = nextSize;
      });
      observer.observe(instance.getCropperCanvas()!);
      setReady(true);
    })()
      .catch((cause: unknown) => {
        if (alive.current)
          setError(
            cause instanceof PhotoEditorError
              ? cause.message
              : editorText("Изображение не загрузилось. Попробуйте ещё раз."),
          );
      })
      .finally(() => window.clearTimeout(deadline));
    return () => {
      alive.current = false;
      controller.abort();
      window.clearTimeout(deadline);
      observer?.disconnect();
      instance?.destroy();
      cropper.current = null;
      if (objectURL) URL.revokeObjectURL(objectURL);
    };
  }, [src, attempt]);

  const chooseAspect = (value: Aspect) => {
    setAspect(value);
    const selection = cropper.current?.getCropperSelection();
    if (!selection || !initial.current) return;
    const ratio =
      value === "free"
        ? NaN
        : value === "original"
          ? initial.current.ratio
          : Number(value.split(":")[0]) / Number(value.split(":")[1]);
    selection.aspectRatio = ratio;
    const image = cropper.current!.getCropperImage()!;
    const surface = cropper.current!.getCropperCanvas()!;
    const frame = fitPhotoRect(
      selection,
      photoCropBounds(image.$getTransform(), sourceSize.current, {
        width: surface.clientWidth,
        height: surface.clientHeight,
      }),
      ratio,
    );
    selection.$change(frame.x, frame.y, frame.width, frame.height, ratio);
  };
  const transform = (action: "left" | "right" | "horizontal" | "vertical" | "in" | "out") => {
    const image = cropper.current?.getCropperImage();
    if (!image) return;
    const selection = cropper.current!.getCropperSelection()!;
    if (action === "in" || action === "out") {
      const bounds = image.getBoundingClientRect();
      const canvas = cropper.current!.getCropperCanvas()!.getBoundingClientRect();
      image.$zoom(
        action === "in" ? 0.1 : -0.1,
        canvas.left + selection.x + selection.width / 2 - bounds.left,
        canvas.top + selection.y + selection.height / 2 - bounds.top,
      );
      return;
    }
    const canvas = cropper.current!.getCropperCanvas()!;
    const next = transformPhoto(
      image.$getTransform(),
      sourceSize.current,
      selection,
      { width: canvas.clientWidth, height: canvas.clientHeight },
      action,
    );
    changingImage.current = true;
    try {
      image.$setTransform(next.matrix);
      if (action === "left" || action === "right") {
        selection.aspectRatio = NaN;
        setAspect("free");
      }
      const frame = fitPhotoRect(
        next.rect,
        photoCropBounds(image.$getTransform(), sourceSize.current, {
          width: canvas.clientWidth,
          height: canvas.clientHeight,
        }),
        selection.aspectRatio,
      );
      selection.$change(frame.x, frame.y, frame.width, frame.height);
    } finally {
      changingImage.current = false;
    }
  };
  const reset = () => {
    const saved = initial.current;
    const image = cropper.current?.getCropperImage();
    const selection = cropper.current?.getCropperSelection();
    if (!saved || !image || !selection) return;
    changingImage.current = true;
    try {
      image.$setTransform(saved.matrix);
      selection.aspectRatio = NaN;
      selection.$change(saved.x, saved.y, saved.width, saved.height);
    } finally {
      changingImage.current = false;
    }
    setAspect("free");
    setError(null);
  };
  const save = async () => {
    if (savingRef.current || !ready) return;
    savingRef.current = true;
    setSaving(true);
    setError(null);
    if (cropper.current) cropper.current.getCropperCanvas()!.disabled = true;
    try {
      const instance = cropper.current!;
      const selection = instance.getCropperSelection()!;
      const surface = instance.getCropperCanvas()!;
      if (
        !photoRectInside(
          selection,
          photoCropBounds(instance.getCropperImage()!.$getTransform(), sourceSize.current, {
            width: surface.clientWidth,
            height: surface.clientHeight,
          }),
        )
      )
        throw new PhotoEditorError(editorText("Рамка должна находиться внутри фотографии."));
      const [a, b] = instance.getCropperImage()!.$getTransform();
      const scale = Math.hypot(a!, b!);
      if (!Number.isFinite(scale) || scale <= 0 || selection.width < 1 || selection.height < 1)
        throw new PhotoEditorError(editorText("Выберите область кадрирования."));
      const factor = Math.min(1 / scale, 1920 / Math.max(selection.width, selection.height));
      const canvas = await selection.$toCanvas({
        width: Math.max(1, Math.round(selection.width * factor)),
        height: Math.max(1, Math.round(selection.height * factor)),
      });
      const blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(
          (value) =>
            value ? resolve(value) : reject(new PhotoEditorError(editorText("Не удалось обработать изображение."))),
          "image/png",
        ),
      );
      if (!alive.current) return;
      await onSave(new File([blob], "edited-image.png", { type: "image/png" }));
      if (alive.current) onClose();
    } catch (cause) {
      if (alive.current)
        setError(
          cause instanceof PhotoEditorError
            ? cause.message
            : editorText("Не удалось сохранить изображение. Попробуйте ещё раз."),
        );
    } finally {
      savingRef.current = false;
      if (cropper.current) cropper.current.getCropperCanvas()!.disabled = false;
      if (alive.current) setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !savingRef.current) onClose();
      }}
    >
      <DialogContent
        className={`kakdela-photo-editor${mobile ? " kakdela-photo-editor-mobile translate-x-0 translate-y-0" : ""}`}
        showCloseButton={false}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onInteractOutside={(event) => event.preventDefault()}
      >
        <header className="photo-editor-header">
          <DialogTitle>{editorText("Редактировать изображение")}</DialogTitle>
          <DialogDescription>
            {editorText("Перемещайте и меняйте размер рамки, чтобы выбрать нужную область фотографии.")}
          </DialogDescription>
        </header>
        <div className="photo-editor-stage">
          <div
            ref={host}
            className="photo-editor-preview"
            tabIndex={0}
            role="group"
            aria-label={editorText("Область кадрирования. Стрелки перемещают рамку, Shift и стрелки меняют её размер.")}
            aria-busy={!ready}
            onKeyDown={(event) => {
              if (!ready || saving || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
              event.preventDefault();
              const dx = event.key === "ArrowLeft" ? -8 : event.key === "ArrowRight" ? 8 : 0;
              const dy = event.key === "ArrowUp" ? -8 : event.key === "ArrowDown" ? 8 : 0;
              if (event.shiftKey) cropper.current?.getCropperSelection()?.$resize("se-resize", dx, dy);
              else cropper.current?.getCropperSelection()?.$move(dx, dy);
            }}
          />
          {!ready && !error && (
            <p className="photo-editor-loading" role="status">
              {editorText("Открываем изображение…")}
            </p>
          )}
        </div>
        <fieldset className="photo-editor-tools" disabled={!ready || saving}>
          <div className="photo-editor-aspects" role="group" aria-label={editorText("Пропорции кадрирования")}>
            {aspects.map((value) => (
              <Button
                key={value}
                variant={aspect === value ? "secondary" : "ghost"}
                size="compact"
                aria-pressed={aspect === value}
                onClick={() => chooseAspect(value)}
              >
                {value === "free" ? editorText("Свободно") : value === "original" ? editorText("Исходные") : value}
              </Button>
            ))}
          </div>
          <div className="photo-editor-transforms" role="group" aria-label={editorText("Поворот и отражение")}>
            <Button
              variant="ghost"
              size="icon"
              aria-label={editorText("Повернуть влево на 90°")}
              title={editorText("Повернуть влево")}
              onClick={() => transform("left")}
            >
              <RotateCcw aria-hidden />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label={editorText("Повернуть вправо на 90°")}
              title={editorText("Повернуть вправо")}
              onClick={() => transform("right")}
            >
              <RotateCw aria-hidden />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label={editorText("Отразить слева направо")}
              title={editorText("Отразить слева направо")}
              onClick={() => transform("horizontal")}
            >
              <TrianglesCenterlineDashedVertical aria-hidden />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label={editorText("Отразить сверху вниз")}
              title={editorText("Отразить сверху вниз")}
              onClick={() => transform("vertical")}
            >
              <TrianglesCenterlineDashedHorizontal aria-hidden />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label={editorText("Уменьшить масштаб")}
              title={editorText("Уменьшить масштаб")}
              onClick={() => transform("out")}
            >
              <ZoomOut aria-hidden />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label={editorText("Увеличить масштаб")}
              title={editorText("Увеличить масштаб")}
              onClick={() => transform("in")}
            >
              <ZoomIn aria-hidden />
            </Button>
            <Button variant="ghost" onClick={reset}>
              <Undo2 aria-hidden />
              {editorText("Сброс")}
            </Button>
          </div>
        </fieldset>
        {error && (
          <div role="alert" className="photo-editor-error">
            <p>{error}</p>
            {!ready && (
              <Button
                variant="outline"
                onClick={() => {
                  setReady(false);
                  setError(null);
                  setAttempt((value) => value + 1);
                }}
              >
                {editorText("Повторить")}
              </Button>
            )}
          </div>
        )}
        <footer className="photo-editor-footer">
          <Button variant="outline" disabled={saving} onClick={onClose}>
            {editorText("Отмена")}
          </Button>
          <Button disabled={!ready || saving} onClick={() => void save()}>
            {saving ? editorText("Сохраняем…") : editorText("Сохранить")}
          </Button>
        </footer>
      </DialogContent>
    </Dialog>
  );
}
