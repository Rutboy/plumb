import { SheetContent } from "@/components/ui/sheet";

import { editorText } from "@/i18n";
import type { ComponentProps, ReactElement, ReactNode, Ref } from "react";
import { CalendarDays, MessageSquare, FileText, Layers2, ListTodo, PanelLeft, Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { NavigationTooltipButton } from "./tooltip-button";
import styles from "./navigation.module.css";

const sections = [
  {
    id: "notes",
    get label() {
      return editorText("Заметки");
    },
    icon: FileText,
  },
  {
    id: "meetings",
    get label() {
      return editorText("Встречи");
    },
    icon: CalendarDays,
  },
  {
    id: "chat",
    get label() {
      return editorText("Чат");
    },
    icon: MessageSquare,
  },
  {
    id: "tasks",
    get label() {
      return editorText("Задачи");
    },
    icon: ListTodo,
  },
] as const;

export function navigationSections(meetingsEnabled: boolean) {
  return meetingsEnabled ? sections : sections.filter((section) => section.id !== "meetings");
}

export function NavigationRail({ children, settings, ...events }: ComponentProps<"nav"> & { settings: ReactNode }) {
  return (
    <nav className={styles.rail} aria-label={editorText("Основная навигация")} {...events}>
      <div className={styles.railTop}>{children}</div>
      <div className={styles.railBottom}>{settings}</div>
    </nav>
  );
}

export function NavigationFooter({ children, columns = 4 }: { children: ReactNode; columns?: 4 | 5 }) {
  return (
    <footer className={styles.mobileFooter}>
      <nav
        aria-label={editorText("Разделы приложения")}
        className={styles.mobileTabs}
        style={columns === 4 ? undefined : { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
      >
        {children}
      </nav>
    </footer>
  );
}

// The R9 context header. Controllers supply actions and the SpaceSwitcher;
// icon order, geometry and keyboard/touch controls have one presentation owner.
export function NavigationContextHeader({
  title,
  spaceName,
  spaceSwitcher,
  searchRef,
  mobile = false,
  pinned = true,
  onSearch,
  onHide,
}: {
  title: string;
  spaceName: string;
  spaceSwitcher(trigger: ReactElement): ReactNode;
  searchRef?: Ref<HTMLButtonElement>;
  mobile?: boolean;
  pinned?: boolean;
  onSearch(): void;
  onHide(): void;
}) {
  return (
    <div className={styles.headerRow}>
      <h2>{title}</h2>
      <div className={styles.headerActions}>
        {spaceSwitcher(
          <NavigationTooltipButton
            variant="ghost"
            size="icon"
            className={styles.headerButton}
            tooltipSide="bottom"
            aria-label={`${editorText("Пространство:")} ${spaceName}`}
          >
            <Layers2 size={16} aria-hidden="true" />
          </NavigationTooltipButton>,
        )}
        <NavigationTooltipButton
          ref={searchRef}
          variant="ghost"
          size="icon"
          className={styles.headerButton}
          tooltipSide="bottom"
          aria-label={editorText("Открыть поиск")}
          onClick={onSearch}
        >
          <Search size={16} aria-hidden="true" />
        </NavigationTooltipButton>
        <NavigationTooltipButton
          variant="ghost"
          size="icon"
          className={styles.headerButton}
          tooltipSide="bottom"
          aria-label={
            mobile
              ? editorText("Закрыть меню")
              : pinned
                ? editorText("Скрыть сайдбар")
                : editorText("Закрепить сайдбар")
          }
          onClick={onHide}
        >
          {mobile ? <X size={16} aria-hidden="true" /> : <PanelLeft size={16} aria-hidden="true" />}
        </NavigationTooltipButton>
      </div>
    </div>
  );
}

export function NavigationContextSearch({
  label,
  value,
  onChange,
  onClose,
}: {
  label: string;
  value: string;
  onChange(value: string): void;
  onClose(): void;
}) {
  return (
    <div className={styles.headerSearch}>
      <Input
        autoFocus
        type="search"
        maxLength={200}
        placeholder={label}
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      <NavigationTooltipButton
        variant="ghost"
        size="icon"
        tooltipSide="bottom"
        aria-label={editorText("Закрыть поиск")}
        onClick={onClose}
      >
        <X size={16} aria-hidden="true" />
      </NavigationTooltipButton>
    </div>
  );
}

export function NavigationContextPanel({
  header,
  footer,
  children,
  className = "",
  ...props
}: Omit<ComponentProps<"div">, "title"> & { header: ReactNode; footer?: ReactNode }) {
  return (
    <div {...props} className={`sidebar ${styles.context} ${className}`}>
      <header className={styles.contextHeader}>{header}</header>
      <div className={`sidebar-content ${styles.contextScroll}`}>{children}</div>
      {footer}
    </div>
  );
}

export function NavigationMenuContent({ className = "", ...props }: ComponentProps<typeof SheetContent>) {
  return (
    <SheetContent
      side="left"
      showCloseButton={false}
      {...props}
      className={`${styles.mobileSheet} sheet-content journal-navigation-sheet ${className}`}
    />
  );
}
