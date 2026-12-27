import { getLanguage } from "@/i18n";
import { editorText } from "@/i18n";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ArrowUpRight, BookOpen, CalendarPlus, Link2, FileUp, MoreHorizontal, Plus } from "lucide-react";
import { useJournalController } from "@/components/journal/shared/journal-controller";
import { useJournalNavigation } from "@/components/navigation/journal-navigation-state";
import {
  NavigationContextHeader,
  NavigationContextPanel,
  NavigationContextSearch,
} from "@/components/navigation/navigation-regions";
import { NavigationTooltipButton } from "@/components/navigation/tooltip-button";
import { NavigationButton } from "@/components/navigation/navigation-button";
import { SpaceSwitcher } from "@/components/space-switcher";
import { SidebarCalendar } from "@/components/sidebar-calendar";
import { SidebarSection } from "@/components/sidebar-section";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuItem,
  DropdownMenuContent,
} from "@/components/ui/dropdown-menu";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { dateKeyInTimeZone, dateKeyToLocalDate, localDateToDateKey } from "@/lib/date";
import { dayPath } from "@/lib/app-view";
import { useMeetingsSession } from "./meetings-session";
import { calendarColor } from "./calendar-colors";
import styles from "./meetings.module.css";

export function MeetingsContext({
  mobile = false,
  footer,
  onHide,
}: {
  mobile?: boolean;
  footer?: ReactNode;
  onHide(): void;
}) {
  const journal = useJournalController(),
    nav = useJournalNavigation(),
    s = useMeetingsSession();
  const [month, setMonth] = useState(() => dateKeyToLocalDate(s.date));
  useEffect(() => setMonth(dateKeyToLocalDate(s.date)), [s.date]);
  const connectionTrigger = useRef<HTMLButtonElement>(null);
  const searchTrigger = useRef<HTMLButtonElement>(null);
  const header = (
    <NavigationContextHeader
      title={editorText("Встречи")}
      spaceName={journal.activeSpace.name}
      mobile={mobile}
      pinned={nav.pinned}
      searchRef={searchTrigger}
      onSearch={() => nav.setSearchOpen(true)}
      onHide={onHide}
      spaceSwitcher={(trigger) => (
        <SpaceSwitcher
          spaces={journal.spaces}
          activeSpace={journal.activeSpace}
          trigger={trigger}
          onSelect={journal.selectSpace}
          onCreate={journal.createSpace}
          onUpdated={journal.updateSpace}
          onDelete={journal.deleteSpace}
          onOpenSettings={nav.openSpaceSettings}
        />
      )}
    />
  );
  const closeSearch = () => {
    nav.setSearchOpen(false);
    s.setQuery("");
    requestAnimationFrame(() => searchTrigger.current?.focus({ preventScroll: true }));
  };
  const query = s.query.trim().toLocaleLowerCase("ru");
  const calendars = s.calendars.filter(
    (c) =>
      !query ||
      c.title.toLocaleLowerCase("ru").includes(query) ||
      s.rangeEvents.some((e) => e.calendarId === c.id && e.title.toLocaleLowerCase("ru").includes(query)),
  );
  const row = (c: (typeof calendars)[number]) => {
    return (
      <div key={c.id}>
        <div className={styles.calendarRow}>
          <Label className={`${styles.calendarLabel} font-normal`}>
            <Checkbox
              className={styles.calendarCheckbox}
              style={{ "--calendar-color": calendarColor(c.color) } as CSSProperties}
              checked={!s.hidden.includes(c.id)}
              onCheckedChange={(checked) => s.toggle(c.id, checked === true)}
            />
            <span>{c.title}</span>
          </Label>
          <NavigationTooltipButton
            variant="ghost"
            size="icon"
            tooltipSide="bottom"
            aria-label={`${editorText("Настройки календаря")} ${c.title}`}
            onClick={() => s.setCalendarDialog(c)}
          >
            <MoreHorizontal size={16} aria-hidden="true" />
          </NavigationTooltipButton>
        </div>
      </div>
    );
  };
  const dayLabel = new Intl.DateTimeFormat(getLanguage(), { day: "numeric", month: "long", year: "numeric" }).format(
    dateKeyToLocalDate(s.date),
  );
  return (
    <NavigationContextPanel
      data-context="meetings"
      className={styles.colors}
      header={
        nav.searchOpen ? (
          <NavigationContextSearch
            label={editorText("Найти встречу или календарь")}
            value={s.query}
            onChange={s.setQuery}
            onClose={closeSearch}
          />
        ) : (
          header
        )
      }
      footer={
        <>
          <div className={styles.journalShortcut}>
            <NavigationButton
              variant="ghost"
              className={styles.journalButton}
              aria-label={`${editorText("Открыть запись журнала за")} ${dayLabel}`}
              onClick={() => {
                if (nav.navigate(dayPath(journal.activeSpace, s.date))) nav.close();
              }}
            >
              <BookOpen size={16} aria-hidden="true" />
              <span className={styles.journalText}>
                <span>{editorText("Запись дня")}</span>
                <span className="ui-meta font-normal">{dayLabel}</span>
              </span>
              <ArrowUpRight size={16} className="ml-auto text-muted-foreground" aria-hidden="true" />
            </NavigationButton>
          </div>
          {footer}
        </>
      }
      onKeyDown={(event) => {
        if (nav.searchOpen && event.key === "Escape") {
          event.stopPropagation();
          closeSearch();
        }
      }}
    >
      {!s.active ? (
        <NavigationButton onClick={() => nav.select("meetings")}>{editorText("Открыть календарь")}</NavigationButton>
      ) : (
        <div className="sidebar-sections">
          <SidebarSection name={editorText("Календарь")} preferenceKey="kakdela:meetings:calendar">
            <SidebarCalendar
              month={month}
              onMonthChange={setMonth}
              selected={s.date}
              notes={[]}
              canDelete={false}
              onDeleteDate={() => {}}
              onSelect={(day) => {
                s.setDate(localDateToDateKey(day));
                nav.close();
              }}
              onToday={() => s.setDate(dateKeyInTimeZone(new Date(), s.timeZone))}
              onOpenWeek={(day) => {
                s.setView("timeGridWeek");
                s.setDate(localDateToDateKey(day));
                nav.close();
              }}
              onOpenMonth={(day) => {
                s.setView("dayGridMonth");
                s.setDate(localDateToDateKey(day));
                nav.close();
              }}
            />
          </SidebarSection>
          <SidebarSection
            name={editorText("Мои календари")}
            preferenceKey="kakdela:meetings:local"
            actions={
              journal.spaces.some((space) => space.role !== "VIEWER") && (
                <NavigationTooltipButton
                  variant="ghost"
                  size="icon"
                  tooltipSide="bottom"
                  aria-label={editorText("Создать календарь")}
                  onClick={() => s.setCalendarDialog("new")}
                >
                  <Plus size={16} aria-hidden="true" />
                </NavigationTooltipButton>
              )
            }
          >
            {calendars.filter((c) => !c.subscription && !c.dav).map(row)}
          </SidebarSection>
          <SidebarSection
            name={editorText("Подключённые")}
            preferenceKey="kakdela:meetings:external"
            actions={
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <NavigationTooltipButton
                    ref={connectionTrigger}
                    variant="ghost"
                    size="icon"
                    tooltipSide="bottom"
                    aria-label={editorText("Добавить подключённый календарь")}
                  >
                    <Plus size={16} aria-hidden="true" />
                  </NavigationTooltipButton>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" collisionPadding={12} className={styles.actionMenu}>
                  <DropdownMenuItem onSelect={() => s.setConnections({ trigger: connectionTrigger.current })}>
                    <CalendarPlus size={16} aria-hidden="true" />
                    {editorText("Внешний календарь")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => s.setImportOpen({ subscription: false, trigger: connectionTrigger.current })}
                  >
                    <FileUp size={16} aria-hidden="true" />
                    {editorText("Импортировать календарь")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => s.setImportOpen({ subscription: true, trigger: connectionTrigger.current })}
                  >
                    <Link2 size={16} aria-hidden="true" />
                    {editorText("Добавить календарь по ссылке")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            }
          >
            {calendars.filter((c) => c.subscription || c.dav).map(row)}
          </SidebarSection>
          {query && !calendars.length && s.rangeState === "ready" && (
            <p className="sidebar-state" role="status">
              {editorText("Среди загруженных данных совпадений нет.")}
            </p>
          )}
        </div>
      )}
    </NavigationContextPanel>
  );
}
