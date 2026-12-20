"use client";

import { editorText } from "@/i18n";
import { Menu, Plus, Settings } from "lucide-react";
import { useEffect, useRef } from "react";
import { useJournalController } from "@/components/journal/shared/journal-controller";
import { Sheet, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { subscribeEditorViewportFrame } from "@/components/editor-visual-viewport";
import { useIsMobile } from "@/hooks/use-mobile";
import { JournalContext } from "@/components/navigation/journal-context";
import { NavigationButton } from "@/components/navigation/navigation-button";
import {
  NavigationFooter,
  NavigationMenuContent,
  navigationSections,
} from "@/components/navigation/navigation-regions";
import { useJournalNavigation } from "@/components/navigation/journal-navigation-state";
import styles from "@/components/navigation/navigation.module.css";

export function MobileNavigation() {
  const mobile = useIsMobile();
  const controller = useJournalController();
  const navigation = useJournalNavigation();
  const burger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(
    () =>
      navigation.mobileOpen && mobile && panel.current
        ? subscribeEditorViewportFrame(window, panel.current)
        : undefined,
    [navigation.mobileOpen, mobile],
  );
  if (!mobile) return null;
  const section = navigation.mobileSection ?? navigation.section;
  const footer = (
    <div className={styles.mobileFooterGroup}>
      <NavigationFooter columns={4}>
        {navigationSections(true).map(({ id, label, icon: Icon }) => (
          <NavigationButton
            key={id}
            variant="ghost"
            className={styles.mobileTab}
            data-active={section === id}
            aria-label={label}
            aria-current={section === id ? "page" : undefined}
            onClick={() => navigation.select(id, true)}
          >
            <Icon size={16} aria-hidden="true" />
            <span>{label}</span>
          </NavigationButton>
        ))}
        <NavigationButton
          variant="ghost"
          className={styles.mobileTab}
          aria-label={editorText("Настройки")}
          aria-haspopup="dialog"
          onClick={() => {
            navigation.close();
            controller.openSettings();
          }}
        >
          <Settings size={16} aria-hidden="true" />
          <span>{editorText("Настройки")}</span>
        </NavigationButton>
      </NavigationFooter>
    </div>
  );
  return (
    <div className="mobile-bar">
      <NavigationButton
        ref={burger}
        variant="ghost"
        size="icon"
        className="icon-button mobile-menu-button"
        aria-label={editorText("Открыть навигацию")}
        onClick={() => {
          navigation.setMobileSection(null);
          navigation.setMobileOpen(true);
        }}
      >
        <Menu className="size-5" aria-hidden="true" />
      </NavigationButton>
      <span className="brand-lockup mobile-bar-brand">
        <img width={17} height={17} src="/plumb.png" alt="Plumb" />
      </span>
      {controller.view.kind === "regular-notes" &&
        controller.view.noteId &&
        controller.activeSpace.role !== "VIEWER" && (
          <NavigationButton
            variant="ghost"
            size="icon"
            className="icon-button mobile-create-note-button"
            aria-label={editorText("Новая заметка")}
            disabled={controller.creatingRegularNote}
            onClick={() => void controller.createRegularNote()}
          >
            <Plus className="size-5" aria-hidden="true" />
          </NavigationButton>
        )}
      <Sheet open={navigation.mobileOpen} onOpenChange={navigation.setMobileOpen}>
        <NavigationMenuContent
          ref={panel}
          onEscapeKeyDown={(event) => {
            if (navigation.searchOpen) event.preventDefault();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            burger.current?.focus({ preventScroll: true });
          }}
        >
          <SheetTitle className="sr-only">{editorText("Навигация по Plumb")}</SheetTitle>
          <SheetDescription className="sr-only">
            {editorText("Разделы, пространства и контекстная навигация")}
          </SheetDescription>
          <JournalContext section={section} mobile footer={footer} onHide={navigation.close} />
        </NavigationMenuContent>
      </Sheet>
    </div>
  );
}
