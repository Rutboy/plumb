import { useIsMobile } from "@/hooks/use-mobile";

import { editorText } from "@/i18n";
import { useCallback, useRef } from "react";
import { Settings } from "lucide-react";
import { useJournalController } from "@/components/journal/shared/journal-controller";
import { JournalContext } from "@/components/navigation/journal-context";
import { useJournalNavigation, type NavigationSection } from "@/components/navigation/journal-navigation-state";
import { NavigationRail, navigationSections } from "@/components/navigation/navigation-regions";
import { NavigationTooltipButton } from "@/components/navigation/tooltip-button";
import { useNavigationFlyout } from "@/components/navigation/use-navigation-flyout";
import styles from "@/components/navigation/navigation.module.css";

export function DesktopNavigation() {
  const mobile = useIsMobile();
  const controller = useJournalController();
  const navigation = useJournalNavigation();
  const { pinned, peek, setPeek, setInput } = navigation;
  const panel = useRef<HTMLElement>(null);
  const controls = useRef<Partial<Record<NavigationSection, HTMLButtonElement | null>>>({});
  const closePeek = useCallback(() => setPeek(null), [setPeek]);
  const returnFocus = useCallback(() => {
    if (peek) controls.current[peek]?.focus({ preventScroll: true });
  }, [peek]);
  const { cancelTimers, scheduleOpen, leave } = useNavigationFlyout({
    pinned,
    mobile,
    open: Boolean(peek),
    panel,
    resetKey: navigation.section,
    onClose: closePeek,
    onReturnFocus: returnFocus,
  });

  if (mobile) return null;
  const shown = peek ?? navigation.section;
  const visible = shown !== "tasks" && (pinned || Boolean(peek));
  return (
    <div className="desktop-sidebar journal-navigation-desktop">
      <NavigationRail
        onPointerLeave={leave}
        settings={
          <NavigationTooltipButton
            variant="ghost"
            size="icon"
            className={styles.railButton}
            aria-label={editorText("Настройки")}
            aria-haspopup="dialog"
            onClick={controller.openSettings}
          >
            <Settings size={16} aria-hidden="true" />
          </NavigationTooltipButton>
        }
      >
        {navigationSections(true).map(({ id, label, icon: Icon }) => (
          <NavigationTooltipButton
            key={id}
            ref={(element) => {
              controls.current[id] = element;
            }}
            variant="ghost"
            size="icon"
            className={styles.railButton}
            aria-label={label}
            aria-current={navigation.section === id ? "page" : undefined}
            data-active={navigation.section === id}
            aria-expanded={id === "tasks" ? undefined : visible && shown === id}
            onPointerEnter={() => {
              if (pinned || !window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;
              cancelTimers();
              setInput("pointer");
              if (id === "tasks") {
                setPeek(null);
                return;
              }
              scheduleOpen(() => setPeek(id));
            }}
            onFocus={cancelTimers}
            onKeyDown={() => setInput("keyboard")}
            onPointerDown={() => setInput("pointer")}
            onClick={() => {
              cancelTimers();
              navigation.select(id);
            }}
          >
            <Icon size={16} aria-hidden="true" />
          </NavigationTooltipButton>
        ))}
      </NavigationRail>
      <aside
        ref={panel}
        className={pinned ? styles.pinned : styles.flyout}
        data-open={visible}
        data-input={navigation.input}
        aria-label={editorText("Контекстная навигация")}
        inert={!visible}
        aria-hidden={!visible}
        style={pinned && shown === "tasks" ? { display: "none" } : undefined}
        onPointerEnter={cancelTimers}
        onPointerLeave={leave}
        onFocusCapture={cancelTimers}
        onBlurCapture={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) leave();
        }}
      >
        {shown !== "tasks" && (
          <JournalContext
            section={shown}
            onHide={() => {
              if (!pinned && shown !== navigation.section && !navigation.select(shown)) return;
              cancelTimers();
              navigation.pin(!pinned);
              if (pinned) controls.current[shown]?.focus({ preventScroll: true });
            }}
          />
        )}
      </aside>
    </div>
  );
}
