import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { ChevronLeft } from "lucide-react";
import { Button } from "./components/ui/button";
import { Textarea } from "./components/ui/textarea";
import type { Translate } from "./i18n";

/** KakDela components/note-header.tsx and the desktop branch of note-scroll-intent.ts. */
export function NoteHeader({
  kind,
  children,
  onCompactChange,
  expanded = false,
}: {
  kind: "journal" | "regular";
  children: ReactNode;
  onCompactChange?: (compact: boolean) => void;
  expanded?: boolean;
}) {
  const markerRef = useRef<HTMLSpanElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  const spacerRef = useRef<HTMLSpanElement>(null);
  const [scrollCompact, setCompact] = useState(false);
  const compact = scrollCompact && !expanded;
  const reportedCompact = useRef<boolean | null>(null);
  const compactRef = useRef(compact);
  const refreshGeometry = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    compactRef.current = compact;
    refreshGeometry.current?.();
  }, [compact]);

  useEffect(() => {
    if (reportedCompact.current === compact) return;
    reportedCompact.current = compact;
    onCompactChange?.(compact);
  }, [compact, onCompactChange]);

  useLayoutEffect(() => {
    const marker = markerRef.current;
    const header = headerRef.current;
    const spacer = spacerRef.current;
    const parent = header?.parentElement;
    if (!marker || !header || !spacer || !parent) return;
    const scroller = header.closest<HTMLElement>("[data-editor-scroll-container]");
    const ownerWindow = header.ownerDocument.defaultView!;
    const scrollTarget = scroller ?? ownerWindow;
    const title = header.querySelector<HTMLElement>("[data-note-header-expanded-content]");
    const actions = header.querySelector<HTMLElement>(".content-header-actions");
    let expandedHeight = header.getBoundingClientRect().height;
    let measuredCompact = false;
    let frame = 0;

    const transitions = () =>
      (header.getAnimations?.({ subtree: true }) ?? []).some(
        (animation) =>
          "transitionProperty" in animation &&
          ["top", "min-height", "font-size", "row-gap", "grid-template-rows", "max-height", "margin-top"].includes(
            String(animation.transitionProperty),
          ) &&
          animation.playState === "running",
      );
    const measure = () => {
      const bounds = header.getBoundingClientRect();
      const animating = transitions();
      if (!compactRef.current && !animating) expandedHeight = bounds.height;
      // A stacked title retains its full measured size while its visible row collapses.
      const fullHeight =
        title && actions
          ? actions.getBoundingClientRect().height +
            title.getBoundingClientRect().height +
            (parseFloat(getComputedStyle(header).getPropertyValue("--note-header-expanded-gap")) || 0)
          : expandedHeight;
      spacer.style.height = `${Math.max(0, fullHeight - bounds.height)}px`;
      const top = scroller?.getBoundingClientRect().top ?? 0;
      parent.style.setProperty("--editor-sticky-top", `${bounds.bottom - top}px`);
      measuredCompact = marker.getBoundingClientRect().bottom < top + (measuredCompact ? 24 : 8);
      setCompact(measuredCompact);
      if (animating) schedule();
    };
    const schedule = () => {
      if (!frame)
        frame = ownerWindow.requestAnimationFrame(() => {
          frame = 0;
          measure();
        });
    };
    refreshGeometry.current = measure;
    measure();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    for (const element of [header, title, actions, scroller]) if (element) observer?.observe(element);
    scrollTarget.addEventListener("scroll", schedule, { passive: true });
    ownerWindow.addEventListener("resize", schedule);
    header.addEventListener("transitionrun", schedule);
    return () => {
      observer?.disconnect();
      scrollTarget.removeEventListener("scroll", schedule);
      ownerWindow.removeEventListener("resize", schedule);
      header.removeEventListener("transitionrun", schedule);
      if (frame) ownerWindow.cancelAnimationFrame(frame);
      refreshGeometry.current = null;
      parent.style.removeProperty("--editor-sticky-top");
    };
  }, []);

  return (
    <>
      <span ref={markerRef} className="note-header-marker" aria-hidden="true" />
      <header
        ref={headerRef}
        className={`content-header note-header ${kind === "regular" ? "regular-note-header" : "journal-note-header"}`}
        data-compact={compact}
      >
        {children}
      </header>
      <span ref={spacerRef} className="note-header-spacer" aria-hidden="true" />
    </>
  );
}

/** Header composition from KakDela components/regular-note-editor.tsx:1050–1096. */
export function RegularNoteHeader({
  id,
  title,
  readOnly,
  backLabel,
  onBack,
  onChange,
  children,
  t,
}: {
  id: string;
  title: string;
  readOnly: boolean;
  backLabel: string;
  onBack?: () => void;
  onChange(value: string): void;
  children: ReactNode;
  t: Translate;
}) {
  const [titleEditing, setTitleEditing] = useState(false);
  const titleTextarea = useRef<HTMLTextAreaElement>(null);
  const displayTitle = title || t("Untitled");
  return (
    <NoteHeader kind="regular" expanded={titleEditing}>
      {onBack && (
        <button type="button" className="regular-note-back-link" onClick={onBack}>
          <ChevronLeft size={20} aria-hidden="true" />
          <span className="regular-note-back-label">{backLabel}</span>
        </button>
      )}
      <Button
        variant="ghost"
        className="regular-note-compact-title"
        aria-label={t(readOnly ? "Show full note title" : "Edit note title")}
        aria-description={displayTitle}
        title={displayTitle}
        onClick={() => {
          flushSync(() => setTitleEditing(true));
          titleTextarea.current?.focus({ preventScroll: true });
        }}
      >
        <span>{displayTitle}</span>
      </Button>
      <div className="regular-note-title-group">
        <div className="regular-note-title-clip">
          <div className="regular-note-title-content" data-note-header-expanded-content>
            <label htmlFor={`regular-note-title-${id}`} className="sr-only">
              {t("Title")}
            </label>
            <Textarea
              ref={titleTextarea}
              id={`regular-note-title-${id}`}
              className="regular-note-title-input regular-note-title-textarea"
              value={title}
              title={displayTitle}
              maxLength={200}
              rows={1}
              placeholder={t("Untitled")}
              readOnly={readOnly}
              onFocus={() => setTitleEditing(true)}
              onBlur={() => setTitleEditing(false)}
              onChange={(event) => {
                const field = event.currentTarget;
                const singleLine = (value: string) => value.replace(/[\r\n\u2028\u2029]/g, " ");
                const value = singleLine(field.value);
                if (value !== field.value) {
                  const start = singleLine(field.value.slice(0, field.selectionStart)).length;
                  const end = singleLine(field.value.slice(0, field.selectionEnd)).length;
                  field.value = value;
                  field.setSelectionRange(start, end);
                }
                onChange(value);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) event.preventDefault();
              }}
            />
          </div>
        </div>
      </div>
      {children}
    </NoteHeader>
  );
}
