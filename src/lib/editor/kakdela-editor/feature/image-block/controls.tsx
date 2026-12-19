import { editorText } from "@/i18n";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { autoUpdate, computePosition, flip, hide, offset, shift } from "@floating-ui/dom";
import { Captions, Crop, Download, MoreHorizontal, RefreshCw } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export const IMAGE_SIZE_PRESETS = [
  {
    value: "small",
    get label() {
      return editorText("Маленький");
    },
    fraction: 0.25,
  },
  {
    value: "medium",
    get label() {
      return editorText("Средний");
    },
    fraction: 0.5,
  },
  {
    value: "large",
    get label() {
      return editorText("Большой");
    },
    fraction: 0.75,
  },
  {
    value: "full",
    get label() {
      return editorText("По ширине");
    },
    fraction: 1,
  },
] as const;

export function imagePresetWidth(columnWidth: number, fraction: number) {
  return Math.max(1, Math.round(columnWidth * fraction));
}

export function imageSizeSelection(width: number | null, columnWidth: number) {
  const preset = IMAGE_SIZE_PRESETS.find(({ fraction }) => width === imagePresetWidth(columnWidth, fraction));
  return (
    preset ?? {
      value: width === null ? "original" : "custom",
      label: width === null ? editorText("Исходный размер") : `${editorText("Произвольно ·")} ${width} px`,
    }
  );
}

type Props = {
  anchor: RefObject<HTMLImageElement | null>;
  onDismiss?(): void;
  busy: boolean;
  width: number | null;
  columnWidth(): number;
  resize(width: number | null): void;
  edit(): void;
  replace(): void;
  caption(): void;
  download(): void;
  downloading: boolean;
};

export function ImageActions(props: Props) {
  const { anchor: anchorRef, columnWidth: measureColumn, onDismiss } = props;
  const toolbar = useRef<HTMLDivElement>(null);
  const sizeMenu = useRef<HTMLDivElement>(null);
  const moreMenu = useRef<HTMLDivElement>(null);
  const moreTrigger = useRef<HTMLButtonElement>(null);
  const captionRequested = useRef(false);
  const downloadRequested = useRef(false);
  const [columnWidth, setColumnWidth] = useState(() => measureColumn());
  const currentSize = imageSizeSelection(props.width, columnWidth);
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const content = toolbar.current;
    if (!anchor || !content) return;
    let revision = 0;
    const cleanup = autoUpdate(anchor, content, () => {
      const current = ++revision;
      void computePosition(anchor, content, {
        strategy: "fixed",
        placement: "top",
        middleware: [offset(8), flip({ padding: 8 }), shift({ padding: 8, crossAxis: true }), hide()],
      }).then(({ x, y, middlewareData }) => {
        if (current !== revision) return;
        Object.assign(content.style, {
          left: `${x}px`,
          top: `${y}px`,
          visibility: middlewareData.hide?.referenceHidden ? "hidden" : "visible",
        });
      });
    });
    return () => {
      revision++;
      cleanup();
    };
  }, [anchorRef]);
  useEffect(() => {
    const document = anchorRef.current?.ownerDocument;
    if (!document || !onDismiss) return;
    const dismissOutside = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (
        [anchorRef.current?.closest(".milkdown-image-block"), toolbar.current, sizeMenu.current, moreMenu.current].some(
          (element) => element?.contains(target),
        )
      )
        return;
      onDismiss();
    };
    document.addEventListener("pointerdown", dismissOutside, true);
    return () => document.removeEventListener("pointerdown", dismissOutside, true);
  }, [anchorRef, onDismiss]);
  useLayoutEffect(() => {
    const block = anchorRef.current?.closest(".milkdown-image-block");
    if (!block || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setColumnWidth(measureColumn()));
    observer.observe(block);
    return () => observer.disconnect();
  }, [anchorRef, measureColumn]);
  const choose = (fraction: number) => props.resize(imagePresetWidth(props.columnWidth(), fraction));
  const caption = () => {
    captionRequested.current = true;
    props.caption();
  };
  return createPortal(
    <div
      ref={toolbar}
      className="image-actions"
      role="group"
      aria-label={editorText("Действия с изображением")}
      contentEditable={false}
    >
      <Select
        value={currentSize.value}
        disabled={props.busy}
        onValueChange={(value) => {
          if (value === "original") {
            props.resize(null);
            return;
          }
          const preset = IMAGE_SIZE_PRESETS.find((preset) => preset.value === value);
          if (preset) choose(preset.fraction);
        }}
      >
        <SelectTrigger
          size="compact"
          className={buttonVariants({
            variant: "ghost",
            size: "compact",
            className: "min-w-0 shrink border-0 py-0 dark:bg-transparent dark:hover:bg-muted",
          })}
          aria-label={`${editorText("Размер изображения:")} ${currentSize.label}`}
        >
          <SelectValue>
            <span className="truncate">{currentSize.label}</span>
          </SelectValue>
        </SelectTrigger>
        <SelectContent ref={sizeMenu} position="popper" align="start">
          <SelectItem value="original">{editorText("Исходный размер")}</SelectItem>
          {IMAGE_SIZE_PRESETS.map(({ label, value }) => (
            <SelectItem key={value} value={value}>
              {label}
            </SelectItem>
          ))}
          {currentSize.value === "custom" && (
            <SelectItem value="custom" disabled>
              {currentSize.label}
            </SelectItem>
          )}
        </SelectContent>
      </Select>
      <Button
        variant="ghost"
        size="compact"
        className="min-w-control-compact"
        disabled={props.busy}
        onClick={props.edit}
      >
        <Crop aria-hidden />
        <span className="max-md:sr-only">{editorText("Редактировать")}</span>
      </Button>
      <Button
        variant="ghost"
        size="compact"
        className="min-w-control-compact"
        disabled={props.busy}
        onClick={props.replace}
      >
        <RefreshCw aria-hidden />
        <span className="max-md:sr-only">{editorText("Заменить")}</span>
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button ref={moreTrigger} variant="ghost" size="icon-compact" aria-label={editorText("Дополнительно")}>
            <MoreHorizontal aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          ref={moreMenu}
          onCloseAutoFocus={(event) => {
            if (captionRequested.current) {
              event.preventDefault();
              captionRequested.current = false;
              props.caption();
            }
            if (downloadRequested.current) {
              event.preventDefault();
              downloadRequested.current = false;
              moreTrigger.current?.focus({ preventScroll: true });
            }
          }}
        >
          <DropdownMenuItem onSelect={caption}>
            <Captions aria-hidden />
            {editorText("Подпись")}
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={props.downloading}
            onSelect={() => {
              downloadRequested.current = true;
              props.download();
            }}
          >
            <Download aria-hidden />
            {editorText("Скачать")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>,
    props.anchor.current?.ownerDocument.body ?? document.body,
  );
}
