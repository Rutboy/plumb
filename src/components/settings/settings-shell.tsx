"use client";

import { editorText } from "@/i18n";
import { useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { ArrowLeft, ChevronRight, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { getSettingsSections, type SettingsSectionId } from "./sections";
import styles from "./settings.module.css";

// DialogContent mounts this navigation while open; ordinary reopening starts at the default.
function SettingsNavigation({
  initialSection,
  navigationDisabled,
  children,
}: {
  initialSection?: SettingsSectionId;
  navigationDisabled?: boolean;

  children(section: SettingsSectionId | null): ReactNode;
}) {
  const isMobile = useIsMobile();
  const sections = getSettingsSections();
  const [navigation, setNavigation] = useState({
    requested: initialSection,
    section: initialSection ?? "general",
    detail: Boolean(initialSection),
  });
  if (navigation.requested !== initialSection) {
    setNavigation({ requested: initialSection, section: initialSection ?? "general", detail: Boolean(initialSection) });
  }
  const heading = useRef<HTMLHeadingElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const navigationButtons = useRef<Partial<Record<SettingsSectionId, HTMLButtonElement | null>>>({});
  const focusDestination = useRef<"heading" | "navigation" | null>(null);
  const showDetail = !isMobile || navigation.detail || Boolean(navigationDisabled);
  const activeSection = showDetail ? navigation.section : null;
  const title = sections.find((section) => section.id === navigation.section)?.title ?? editorText("Основные");

  useLayoutEffect(() => {
    scroller.current?.scrollTo?.({ top: 0 });
    if (focusDestination.current === "heading") heading.current?.focus();
    if (focusDestination.current === "navigation") navigationButtons.current[navigation.section]?.focus();
    focusDestination.current = null;
  }, [navigation.section, navigation.detail, isMobile]);

  function selectSection(section: SettingsSectionId) {
    if (isMobile) focusDestination.current = "heading";
    setNavigation((current) => ({ ...current, section, detail: true }));
  }

  return (
    <>
      {isMobile && showDetail && (
        <div className="shrink-0 border-b px-4 py-2">
          <Button
            variant="ghost"
            className="px-3"
            disabled={navigationDisabled}
            onClick={() => {
              focusDestination.current = "navigation";
              setNavigation((current) => ({ ...current, detail: false }));
            }}
          >
            <ArrowLeft aria-hidden="true" />
            {editorText("Назад")}
          </Button>
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        {(!isMobile || !showDetail) && (
          <nav
            aria-label={editorText("Разделы настроек")}
            className={cn(
              "min-h-0 shrink-0 overflow-y-auto overscroll-contain p-3",
              isMobile ? "w-full" : "w-44 border-r bg-muted/20",
            )}
          >
            <div className="grid gap-1">
              {sections.map((section) => (
                <Button
                  key={section.id}
                  disabled={navigationDisabled}
                  ref={(element) => {
                    navigationButtons.current[section.id] = element;
                  }}
                  variant="ghost"
                  aria-current={activeSection === section.id ? "page" : undefined}
                  aria-controls={activeSection ? "settings-panel" : undefined}
                  className={cn(
                    "min-h-control w-full justify-between px-3",
                    activeSection === section.id && styles.currentSection,
                    activeSection === section.id &&
                      "bg-accent text-accent-foreground hover:bg-accent focus-visible:bg-accent dark:hover:bg-accent dark:focus-visible:bg-accent",
                  )}
                  onClick={() => selectSection(section.id)}
                >
                  {section.title}
                  {isMobile && <ChevronRight className="text-muted-foreground" aria-hidden="true" />}
                </Button>
              ))}
            </div>
          </nav>
        )}
        <div
          ref={scroller}
          className={cn(
            "min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain px-4 py-6 md:px-6",
            !showDetail && "hidden",
          )}
        >
          <section
            id="settings-panel"
            aria-labelledby={showDetail ? "settings-section-title" : undefined}
            className="grid min-w-0 gap-6"
          >
            {showDetail && (
              <div className="flex items-center gap-2">
                <h2
                  ref={heading}
                  id="settings-section-title"
                  tabIndex={-1}
                  className="text-base font-semibold outline-none focus-visible:focus-indicator"
                >
                  {title}
                </h2>
              </div>
            )}
            {children(activeSection)}
          </section>
        </div>
      </div>
    </>
  );
}

export function SettingsShell({
  initialSection,
  navigationDisabled,
  closingDisabled,
  children,
  onCloseAutoFocus,
}: {
  initialSection?: SettingsSectionId;
  navigationDisabled?: boolean;

  closingDisabled: boolean;
  children(section: SettingsSectionId | null): ReactNode;
  onCloseAutoFocus?: ComponentProps<typeof DialogContent>["onCloseAutoFocus"];
}) {
  return (
    <DialogContent
      data-settings-shell="true"
      overlayClassName={styles.overlay}
      className={cn(
        styles.dialog,
        "flex h-[min(40rem,calc(100dvh-2rem))] max-w-3xl flex-col gap-0 overflow-hidden p-0",
      )}
      showCloseButton={false}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <DialogHeader className="h-16 shrink-0 flex-row items-center justify-between gap-4 border-b px-4 md:px-6">
        <DialogTitle className="text-lg font-semibold tracking-tight">{editorText("Настройки")}</DialogTitle>
        <DialogDescription className="sr-only">
          {editorText("Выберите раздел, чтобы изменить настройки Plumb.")}
        </DialogDescription>
        <DialogClose asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={editorText("Закрыть")}
            disabled={closingDisabled}
          >
            <X aria-hidden="true" />
          </Button>
        </DialogClose>
      </DialogHeader>
      <SettingsNavigation initialSection={initialSection} navigationDisabled={navigationDisabled}>
        {children}
      </SettingsNavigation>
    </DialogContent>
  );
}
