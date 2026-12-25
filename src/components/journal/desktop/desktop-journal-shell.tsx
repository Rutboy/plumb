import { useIsMobile } from "@/hooks/use-mobile";
import { MobileNavigation } from "@/components/journal/mobile/mobile-navigation";

import { editorText } from "@/i18n";
import { SmartFolderPage } from "@/components/smart-folder-page";
import { Feed } from "@/components/feed";
import { DesktopNavigation } from "@/components/journal/desktop/desktop-navigation";
import { useJournalController } from "@/components/journal/shared/journal-controller";
import { RegularNotesPage } from "@/components/regular-notes-page";
import { FolderPage } from "@/components/folder-page";
import { dateKeyToLocalDate } from "@/lib/date";
import { getISOWeek } from "date-fns";
import { usePathname } from "@/navigation";
import { useLayoutEffect, useRef } from "react";
export function DesktopJournal({ children }: { children: React.ReactNode }) {
  const controller = useJournalController();
  const { view } = controller;
  const mobile = useIsMobile();
  const pathname = usePathname();
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (scrollContainerRef.current) scrollContainerRef.current.scrollTop = 0;
  }, [pathname]);

  return (
    <main className="journal-layout journal-layout-desktop journal-navigation-layout" data-journal-experience="desktop">
      <DesktopNavigation />
      <div
        ref={scrollContainerRef}
        className="journal-content ym-hide-content"
        data-editor-scroll-container="true"
        data-chat={view.kind === "chat" || undefined}
        data-chat-layout={view.kind === "chat" && mobile ? "mobile" : undefined}
      >
        <MobileNavigation />
        {children}
        {view.kind === "week" && (
          <Feed
            space={controller.activeSpace}
            from={view.from}
            to={view.to}
            title={`${editorText("Неделя")} ${getISOWeek(dateKeyToLocalDate(view.from))}`}
            subtitle={view.title}
            emptyText={editorText("На этой неделе пока нет записей.")}
          />
        )}
        {view.kind === "month" && (
          <Feed
            space={controller.activeSpace}
            from={view.from}
            to={view.to}
            title={view.title}
            emptyText={editorText("В этом месяце пока нет записей.")}
          />
        )}
        {view.kind === "regular-notes" &&
          (view.smartFolder ? (
            <SmartFolderPage key={`${controller.activeSpace.id}:${view.smartFolder}`} folder={view.smartFolder} />
          ) : view.folderId ? (
            <FolderPage key={view.folderId} folderId={view.folderId} experience="desktop" />
          ) : view.noteId ? null : (
            <RegularNotesPage experience="desktop" />
          ))}
      </div>
    </main>
  );
}
