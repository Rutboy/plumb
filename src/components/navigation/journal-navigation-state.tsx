"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useRouter } from "@/navigation";
import { useJournalController } from "@/components/journal/shared/journal-controller";
import { dayPath, tasksPath, meetingsPath } from "@/lib/app-view";
import { localDateToDateKey, type DateKey } from "@/lib/date";
import type { TaskView } from "@/lib/task-contract";
import { useNoteListSource } from "@/hooks/use-note-list-source";
import { SpaceSettingsDialog } from "@/components/space-settings-dialog";
import type { SpaceSummary } from "@/lib/space";

export type NavigationSection = "notes" | "tasks" | "meetings" | "chat";
const preferenceEvent = "navigation-pin-changed";
const subscribe = (notify: () => void) => {
  window.addEventListener("storage", notify);
  window.addEventListener(preferenceEvent, notify);
  return () => {
    window.removeEventListener("storage", notify);
    window.removeEventListener(preferenceEvent, notify);
  };
};
const NavigationContext = createContext<ReturnType<typeof useNavigationState> | null>(null);

function useNavigationState() {
  const controller = useJournalController();
  const router = useRouter();
  const source = useNoteListSource();
  const section: NavigationSection =
    controller.view.kind === "chat"
      ? "chat"
      : controller.view.kind === "meetings"
        ? "meetings"
        : controller.view.kind === "tasks"
          ? "tasks"
          : "notes";
  const taskFilter = controller.view.kind === "tasks" ? controller.view.filter : undefined;
  const preferenceKey = `kakdela:navigation:${controller.account.accountId}:pinned`;
  const storedPinned = useSyncExternalStore(
    subscribe,
    () => {
      try {
        return localStorage.getItem(preferenceKey) !== "false";
      } catch {
        return true;
      }
    },
    () => true,
  );
  const [localPin, setLocalPin] = useState<boolean | null>(null);
  const pinned = localPin ?? storedPinned;
  const [peek, setPeek] = useState<NavigationSection | null>(null);
  const [input, setInput] = useState<"pointer" | "keyboard">("pointer");
  const [mobileOpen, setMobileOpen] = useState(false);
  const [mobileSection, setMobileSection] = useState<NavigationSection | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [settingsTarget, openSpaceSettings] = useState<SpaceSummary | null>(null);
  const lastChat = useRef("/chat");
  useEffect(() => {
    function deleted(event: Event) {
      if (lastChat.current === "/chat/" + (event as CustomEvent<string>).detail) lastChat.current = "/chat";
    }
    window.addEventListener("chat-deleted", deleted);
    return () => window.removeEventListener("chat-deleted", deleted);
  }, []);
  const lastNotes = useRef<{ spaceId: string; path: string } | null>(null);
  const lastTasksFilter = useRef<TaskView>("all");
  const pendingNavigation = useRef<{ kind: "section" | "day"; from: string } | null>(null);
  useLayoutEffect(() => {
    pendingNavigation.current = null;
  }, [controller.viewPath, controller.activeSpace.id]);
  useEffect(() => {
    if (section === "chat") lastChat.current = controller.viewPath.split("?")[0]!;
    if (section === "notes")
      lastNotes.current = { spaceId: controller.activeSpace.id, path: source || controller.viewPath };
    if (taskFilter) lastTasksFilter.current = taskFilter;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setPeek((current) => (current === section ? current : null));
      setSearchOpen(false);
      setMobileOpen(false);
      setMobileSection(null);
    });
    return () => {
      cancelled = true;
    };
  }, [controller.viewPath, controller.activeSpace.id, section, source, taskFilter]);
  const navigate = useCallback(
    (path: string, track?: "section" | "day") => {
      pendingNavigation.current = track ? { kind: track, from: controller.viewPath } : null;
      router.push(path);
      return true;
    },
    [router, controller.viewPath],
  );
  const keepCurrentRoute = (kind: "section" | "day") => {
    const currentHref = controller.viewPath;
    if (pendingNavigation.current?.kind !== kind || pendingNavigation.current.from !== currentHref) return false;
    // Cancel the pending transition at the exact current URL without leaving it.
    pendingNavigation.current = null;
    router.replace(currentHref);
    return true;
  };
  const selectDay = (date: DateKey, reselect = false) => {
    if (reselect && controller.view.kind === "day" && controller.view.date === date) return keepCurrentRoute("day");
    return navigate(dayPath(controller.activeSpace, date), "day");
  };
  const close = useCallback(() => {
    setMobileOpen(false);
    setPeek(null);
    setSearchOpen(false);
  }, []);
  const select = (next: NavigationSection, mobile = false) => {
    setSearchOpen(false);
    if (mobile && next === "meetings" && section === "meetings") {
      setMobileSection(next);
      return true;
    }
    if (mobile && next !== "tasks" && next !== "meetings") {
      setMobileSection(next);
      return true;
    }
    if (!mobile && next === section) keepCurrentRoute("section");
    if (next !== section) {
      const path =
        next === "chat"
          ? lastChat.current + "?spaceId=" + controller.activeSpace.id
          : next === "meetings"
            ? meetingsPath(
                controller.activeSpace,
                controller.view.kind === "day" ? controller.view.date : localDateToDateKey(new Date()),
              )
            : next === "tasks"
              ? tasksPath(controller.activeSpace, lastTasksFilter.current)
              : lastNotes.current?.spaceId === controller.activeSpace.id
                ? lastNotes.current.path
                : dayPath(controller.activeSpace, localDateToDateKey(new Date()));
      if (!navigate(path, mobile ? undefined : "section")) return false;
    }
    setPeek(!pinned && next !== "tasks" ? next : null);
    if (next === "tasks") close();
    return true;
  };
  const pin = (value: boolean) => {
    try {
      localStorage.setItem(preferenceKey, String(value));
      setLocalPin(null);
      window.dispatchEvent(new Event(preferenceEvent));
    } catch {
      setLocalPin(value);
    }
    setPeek(null);
  };
  useEffect(() => {
    const openSearch = () => {
      setSearchOpen(true);
      setMobileOpen(true);
      setMobileSection("notes");
      setPeek("notes");
    };
    window.addEventListener("open-note-search", openSearch);
    return () => window.removeEventListener("open-note-search", openSearch);
  }, []);
  return {
    section,
    pinned,
    pin,
    peek,
    setPeek,
    input,
    setInput,
    mobileOpen,
    setMobileOpen,
    mobileSection,
    setMobileSection,
    searchOpen,
    setSearchOpen,
    close,
    select,
    selectDay,
    navigate,
    settingsTarget,
    openSpaceSettings,
  };
}

export function JournalNavigationProvider({ children }: { children: ReactNode }) {
  const { account } = useJournalController();
  return <AccountNavigation key={account.accountId}>{children}</AccountNavigation>;
}
function AccountNavigation({ children }: { children: ReactNode }) {
  const value = useNavigationState();
  const controller = useJournalController();
  return (
    <NavigationContext.Provider value={value}>
      {children}
      {value.settingsTarget && (
        <SpaceSettingsDialog
          key={value.settingsTarget.id}
          spaces={controller.spaces}
          space={value.settingsTarget}
          onOpenChange={(open) => {
            if (!open) value.openSpaceSettings(null);
          }}
          onUpdated={controller.updateSpace}
          onDeleted={controller.deleteSpace}
        />
      )}
    </NavigationContext.Provider>
  );
}
export function useJournalNavigation() {
  const value = useContext(NavigationContext);
  if (!value) throw new Error("JournalNavigationProvider is required");
  return value;
}
