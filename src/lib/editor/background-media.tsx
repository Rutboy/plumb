import { Button } from "@/components/ui/button";
import { tFor } from "@/i18n";
import type { Language } from "@/model";
import {
  useContext,
  createContext,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

export type NoteMediaSource = {
  workspace: string;
  id: string;
  day?: string | null;
  title?: string;
  workspaceName?: string;
};

type Phase = "importing" | "saving" | "done" | "failed" | "cancelled" | "changed" | "save-failed" | "copy" | "history";
export type NoteMediaStatus = {
  phase: Phase;
  label?: string;
  replacement?: boolean;
  cancel?: () => void;
  retry?: () => void;
  recover?: () => void;
  discard?: () => void;
};
type MediaStart = NoteMediaStatus & { inline?: boolean };
type Task = MediaStart & { id: string; source: NoteMediaSource; entry?: Entry };
type EditorContent = (paused: boolean) => ReactNode;
type Entry = {
  key: string;
  source: NoteMediaSource;
  container: HTMLElement;
  slot?: HTMLElement;
  render: EditorContent;
};

const startPhase = { phase: "importing" } as const;
const unresolved = (task: Task) => ["importing", "saving", "save-failed"].includes(task.phase);
const active = (task: Task) => unresolved(task) || Boolean(task.retry);

function createStage() {
  const entries = new Map<string, Entry>();
  const tasks = new Map<string, Task>();
  const listeners = new Set<() => void>();
  let snapshot = { entries: [...entries.values()], tasks: [...tasks.values()] };
  const publish = () => {
    snapshot = { entries: [...entries.values()], tasks: [...tasks.values()] };
    listeners.forEach((listen) => listen());
  };
  const prune = (entry: Entry) => {
    if (
      entries.get(entry.key) === entry &&
      !entry.slot &&
      ![...tasks.values()].some((task) => task.entry === entry && active(task))
    ) {
      entry.container.remove();
      entries.delete(entry.key);
      for (const [id, task] of tasks) {
        if (task.entry === entry) tasks.set(id, { ...task, source: entry.source, entry: undefined });
      }
    }
  };
  return {
    snapshot: () => snapshot,
    subscribe(listen: () => void) {
      listeners.add(listen);
      return () => {
        listeners.delete(listen);
      };
    },
    active: () => [...tasks.values()].some(active),
    connect(key: string, slot: HTMLElement, source: NoteMediaSource, render: EditorContent) {
      let entry = entries.get(key);
      if (!entry) {
        const container = slot.ownerDocument.createElement("div");
        container.style.display = "contents";
        entry = { key, source, container, render };
        entries.set(key, entry);
      }
      entry.slot = slot;
      entry.source = source;
      entry.render = render;
      entry.container.style.display = "contents";
      entry.container.inert = false;
      if (entry.container.parentElement !== slot) slot.append(entry.container);
      publish();
    },
    disconnect(key: string, slot: HTMLElement) {
      const entry = entries.get(key);
      if (entry?.slot !== slot) return;
      entry.slot = undefined;
      entry.container.inert = true;
      // The Slot DOM can be reused by the next note. Keep the parked editor
      // outside document-level selectors and focus without unmounting it.
      entry.container.remove();
      // The next Slot may attach the same note in this commit.
      queueMicrotask(() => {
        prune(entry);
        publish();
      });
    },
    begin(entry: Entry, initial: MediaStart = startPhase) {
      const id = crypto.randomUUID();
      const update = (status: NoteMediaStatus) => {
        const previous = tasks.get(id);
        if (!previous) return;
        const { inline } = previous;
        const task = { ...status, inline, label: status.label ?? previous.label, id, source: entry.source, entry };
        if (inline && (status.phase === "cancelled" || (entry.slot && status.phase === "done"))) tasks.delete(id);
        else tasks.set(id, task);
        publish();
        if (!active(task))
          queueMicrotask(() => {
            prune(entry);
            publish();
          });
      };
      tasks.set(id, { ...initial, id, source: entry.source, entry });
      publish();
      return update;
    },
    dismiss(task: Task) {
      if (tasks.get(task.id) !== task || unresolved(task)) return;
      task.discard?.();
      tasks.delete(task.id);
      if (task.entry) prune(task.entry);
      publish();
    },
  };
}

type Stage = ReturnType<typeof createStage>;
const stages = new Set<Stage>();
const StageContext = createContext<Stage | null>(null);
const EntryContext = createContext<Entry | null>(null);

export function mediaSourcesActive() {
  return [...stages].some((stage) => stage.active());
}

export function NoteMediaStage({ children }: { children: ReactNode }) {
  const [stage] = useState(createStage);
  const { entries } = useSyncExternalStore(stage.subscribe, stage.snapshot);
  useLayoutEffect(() => {
    stages.add(stage);
    return () => {
      stages.delete(stage);
    };
  }, [stage]);
  return (
    <StageContext.Provider value={stage}>
      {children}
      {entries.map((entry) =>
        createPortal(
          <EntryContext.Provider value={entry}>{entry.render(!entry.slot)}</EntryContext.Provider>,
          entry.container,
          entry.key,
        ),
      )}
    </StageContext.Provider>
  );
}

export function NoteMediaSlot({ source, children }: { source: NoteMediaSource; children: EditorContent }) {
  const stage = useContext(StageContext);
  const key = JSON.stringify([source.workspace, source.id]);
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = slot.current;
    return () => {
      if (node) stage?.disconnect(key, node);
    };
  }, [key, stage]);
  useLayoutEffect(() => {
    if (slot.current) stage?.connect(key, slot.current, source, children);
  });
  return stage ? <div ref={slot} className="contents" /> : children(false);
}

export function useNoteMedia() {
  const stage = useContext(StageContext);
  const entry = useContext(EntryContext);
  return stage && entry
    ? {
        begin: (status?: MediaStart) => stage.begin(entry, status),
        paused: () => !entry.slot,
      }
    : null;
}

const labels = {
  importing: ["Import in progress", "Импорт продолжается"],
  saving: ["Saving to the original note…", "Сохраняем в исходную заметку…"],
  done: ["File added", "Файл добавлен"],
  cancelled: ["Import cancelled", "Импорт отменён"],
  changed: [
    "The original note or block changed. The file was not added.",
    "Исходная заметка или блок изменились. Файл не добавлен.",
  ],
  "save-failed": ["Could not save to the original note.", "Не удалось сохранить в исходную заметку."],
  copy: ["Draft saved as a copy", "Черновик сохранён как копия"],
  history: ["Draft kept in note history", "Черновик сохранён в истории заметки"],
  failed: ["Could not import the file", "Не удалось импортировать файл"],
  replacement: [
    "Could not replace the file. The original attachment was kept.",
    "Не удалось заменить файл. Исходное вложение сохранено.",
  ],
  open: ["Open note", "Открыть заметку"],
  area: ["Media imports", "Импорт медиа"],
};

export function BackgroundMediaStatus({
  language,
  navigate,
  canNavigate,
}: {
  language: Language;
  navigate: (source: NoteMediaSource) => void;
  canNavigate?: (source: NoteMediaSource) => boolean;
}) {
  const stage = useContext(StageContext);
  return stage && <MediaStatusList stage={stage} language={language} navigate={navigate} canNavigate={canNavigate} />;
}

function MediaStatusList({
  stage,
  language,
  navigate,
  canNavigate,
}: {
  stage: Stage;
  language: Language;
  navigate: (source: NoteMediaSource) => void;
  canNavigate?: (source: NoteMediaSource) => boolean;
}) {
  const { tasks } = useSyncExternalStore(stage.subscribe, stage.snapshot);
  const visible = tasks.filter(
    (task) => !(task.inline && task.entry?.slot && (task.phase === "importing" || task.phase === "saving")),
  );
  const t = tFor(language);
  const label = (key: keyof typeof labels) => labels[key][language === "en" ? 0 : 1];
  if (!visible.length) return null;
  return (
    <section
      aria-label={label("area")}
      className="shrink-0 overflow-auto max-h-48 border-b border-border bg-surface px-3"
    >
      <ul className="divide-y divide-border">
        {visible.map((task) => {
          const source = task.entry?.source ?? task.source;
          const title = source.title || source.day || t("Untitled");
          const dismissible = !unresolved(task);
          return (
            <li key={task.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <div className="min-w-0 grow">
                <p role="status">{label(task.phase === "failed" && task.replacement ? "replacement" : task.phase)}</p>
                <p className="line-clamp-2 break-words text-muted-foreground" title={title}>
                  {[source.workspaceName, title, task.label].filter(Boolean).join(" · ")}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                {canNavigate?.(source) !== false && (
                  <Button
                    size="compact"
                    variant="link"
                    aria-label={`${label("open")}: ${title}`}
                    onClick={() => navigate(source)}
                  >
                    {label("open")}
                  </Button>
                )}
                {task.cancel && (
                  <Button size="compact" variant="ghost" onClick={task.cancel}>
                    {t("Cancel")}
                  </Button>
                )}
                {task.retry && (
                  <Button size="compact" variant="outline" onClick={task.retry}>
                    {t("Retry")}
                  </Button>
                )}
                {task.recover && (
                  <Button size="compact" variant="outline" onClick={task.recover}>
                    {t("Save a copy")}
                  </Button>
                )}
                {dismissible && (
                  <Button size="compact" variant="ghost" onClick={() => stage.dismiss(task)}>
                    {t("Close")}
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
