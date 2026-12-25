"use client";

import { editorText as t } from "@/i18n";
import { useEffect, useRef, useState } from "react";
import { FileText, FileSpreadsheet, LoaderCircle, RotateCcw, X, type LucideIcon } from "lucide-react";
import {
  Attachment,
  AttachmentAction,
  AttachmentActions,
  AttachmentContent,
  AttachmentDescription,
  AttachmentMedia,
  AttachmentTitle,
  AttachmentTrigger,
} from "@/components/ui/attachment";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

export type DocumentCardState = "idle" | "uploading" | "processing" | "done" | "error" | "deleting";

// Chat-specific composition of the existing Attachment primitive. All file
// operations and full-name/error disclosure stay with the caller.
export function ChatDocumentCard({
  name,
  format,
  description,
  errorDescription,
  state = "done",
  onOpen,
  onRemove,
  onRetry,
  removeDisabled = false,
  icon,
  openLabel,
}: {
  name: string;
  format: string;
  description: string;
  errorDescription?: string;
  state?: DocumentCardState;
  onOpen: () => void;
  onRemove?: () => void;
  onRetry?: () => void;
  removeDisabled?: boolean;
  icon?: LucideIcon;
  openLabel?: string;
}) {
  const title = useRef<HTMLSpanElement>(null),
    secondary = useRef<HTMLSpanElement>(null);
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const [clipped, setClipped] = useState({ name: false, error: false });
  useEffect(() => {
    const measure = () => {
      const next = {
        name: Boolean(title.current && title.current.scrollWidth > title.current.clientWidth),
        error: Boolean(
          errorDescription && secondary.current && secondary.current.scrollWidth > secondary.current.clientWidth,
        ),
      };
      setClipped((previous) => (previous.name === next.name && previous.error === next.error ? previous : next));
      if (!next.name && !next.error) setTooltipOpen(false);
    };
    const observer = new ResizeObserver(measure);
    if (title.current) observer.observe(title.current);
    if (secondary.current) observer.observe(secondary.current);
    const fonts = title.current?.ownerDocument.fonts;
    fonts?.addEventListener("loadingdone", measure);
    return () => {
      observer.disconnect();
      fonts?.removeEventListener("loadingdone", measure);
    };
  }, [name, description, errorDescription]);
  const pending = ["uploading", "processing", "deleting"].includes(state);
  const Icon = pending ? LoaderCircle : (icon ?? (["CSV", "XLSX"].includes(format) ? FileSpreadsheet : FileText));
  return (
    <Attachment
      state={state === "deleting" ? "processing" : state}
      className="w-60 max-w-full flex-nowrap gap-0! p-0!"
      aria-busy={pending || undefined}
      onPointerDownCapture={(event) => {
        event.currentTarget.dataset.pointerFocus = "true";
      }}
      onKeyDownCapture={(event) => {
        delete event.currentTarget.dataset.pointerFocus;
      }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          delete event.currentTarget.dataset.pointerFocus;
      }}
    >
      <AttachmentMedia className="m-2">
        <Icon aria-hidden="true" className={`size-4 ${pending ? "animate-spin motion-reduce:animate-none" : ""}`} />
      </AttachmentMedia>
      <AttachmentContent className="px-0! py-2!">
        <AttachmentTitle ref={title}>{name}</AttachmentTitle>
        <AttachmentDescription
          ref={secondary}
          className="text-muted-foreground group-data-[state=error]/attachment:text-destructive"
        >
          {description}
        </AttachmentDescription>
      </AttachmentContent>
      <Tooltip open={tooltipOpen} onOpenChange={(open) => setTooltipOpen(open && (clipped.name || clipped.error))}>
        <TooltipTrigger asChild>
          <AttachmentTrigger
            data-document-action="open"
            aria-label={openLabel ?? `${t("Сведения о файле")}: ${name}. ${errorDescription ?? description}`}
            onClick={onOpen}
          />
        </TooltipTrigger>
        <TooltipContent side="top" collisionPadding={8} className="grid gap-2">
          {clipped.name && <span className="font-medium">{name}</span>}
          {clipped.error && <span>{errorDescription}</span>}
        </TooltipContent>
      </Tooltip>
      {(onRemove || onRetry) && (
        <AttachmentActions>
          {onRetry && (
            <AttachmentAction
              data-document-action="retry"
              type="button"
              size="icon"
              aria-label={`${t("Повторить")}: ${name}`}
              onClick={onRetry}
            >
              <RotateCcw aria-hidden="true" />
            </AttachmentAction>
          )}
          {onRemove && (
            <AttachmentAction
              data-document-action="remove"
              type="button"
              size="icon"
              disabled={removeDisabled || state === "deleting"}
              aria-label={`${pending && state !== "deleting" ? t("Отменить и удалить") : t("Удалить")}: ${name}`}
              onClick={onRemove}
            >
              <X aria-hidden="true" />
            </AttachmentAction>
          )}
        </AttachmentActions>
      )}
    </Attachment>
  );
}
