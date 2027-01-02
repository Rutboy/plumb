import { NavigationTooltip } from "@/components/navigation/tooltip-button";
import { getLanguage, editorText } from "@/i18n";
import { DeleteRegularNoteButton } from "@/components/delete-regular-note-button";
import { notePathForId } from "@/lib/app-view";
import { useNoteListSource } from "@/hooks/use-note-list-source";

import {
  DndContext,
  DragOverlay,
  MouseSensor,
  getClientRect,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type ClientRect,
  type DragStartEvent,
} from "@dnd-kit/core";
import { hashtagMatchesQuery } from "@/lib/hashtags";
import { useJournalController } from "@/components/journal/shared/journal-controller";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { FolderNoteCardContent as CardContent } from "@/components/folder-note-card-content";
import { FolderActiveFilters, FolderFiltersControl, FolderFilterEmpty } from "@/components/folder-filters-control";
import { useFolderFilters } from "@/lib/client/use-folder-filters";
import {
  EMPTY_FOLDER_FILTERS,
  filteredInsertionBeforeId,
  folderFilterOptions,
  folderFiltersCount,
  matchesFolderFilters,
  toggleFolderFilter,
  type FolderFilters,
} from "@/lib/folder-filters";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { folderPath, notesRootPath } from "@/lib/app-view";
import {
  useFolderBoard,
  type FolderBoard,
  type FolderViewMode,
  type KanbanCard,
  type KanbanColumn,
} from "@/lib/client/kanban";
import { createRegularNoteWithTitle, regularNoteDisplayTitle } from "@/lib/client/regular-notes";
import { useKanbanSplitWidth } from "@/lib/client/use-kanban-split-width";
import { KanbanTouchSensor, kanbanEdgeVelocity } from "@/lib/client/kanban-touch-sensor";
import { descendantFolderIds, sortedFolderChildren, sortedNoteChildren } from "@/lib/regular-note-tree";
import { extractUniqueHashtags } from "@/lib/hashtags";
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpToLine,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns3,
  ExternalLink,
  FileText,
  Folder,
  FolderInput,
  GripVertical,
  List,
  Maximize2,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { Link } from "@/navigation";
import { useRouter } from "@/navigation";
import { createPortal } from "react-dom";
import {
  Fragment,
  type FormEvent,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

const BOARD_COLUMN_WIDTH = 300;
const BOARD_COLUMN_GAP = 12;
const BOARD_STYLE = {
  "--board-column-width": `${BOARD_COLUMN_WIDTH}px`,
  "--board-column-gap": `${BOARD_COLUMN_GAP}px`,
} as React.CSSProperties;
type BoardDrag = { kind: "card" | "column"; id: string };
type BoardPreview =
  { kind: "card"; columnId: string | null; beforeId: string | null } | { kind: "column"; beforeId: string | null };
type GripProps = Pick<ReturnType<typeof useDraggable>, "setActivatorNodeRef" | "attributes" | "listeners">;

function CardMenuPreview() {
  // Preserve the text measure of a real card without adding an overlay control.
  return (
    <Button asChild variant="ghost" size="icon" className="kanban-card-menu">
      <span aria-hidden="true">
        <MoreHorizontal />
      </span>
    </Button>
  );
}

function DraggableCard({
  id,
  disabled,
  origin,
  children,
}: {
  id: string;
  disabled: boolean;
  origin: boolean;
  children: (activator: Pick<GripProps, "setActivatorNodeRef">) => ReactNode;
}) {
  const { setNodeRef, setActivatorNodeRef, listeners } = useDraggable({
    id: `card:${id}`,
    disabled,
    data: { kind: "card", id },
  });
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const surface = surfaceRef.current;
    if (disabled || !surface) return;
    const allowTouchCancellation = () => {};
    surface.addEventListener("touchmove", allowTouchCancellation, { passive: false });
    return () => surface.removeEventListener("touchmove", allowTouchCancellation);
  }, [disabled]);
  return (
    <div
      ref={(node) => {
        setNodeRef(node);
        surfaceRef.current = node;
      }}
      className="kanban-card"
      data-kanban-card-id={id}
      data-draggable={!disabled || undefined}
      data-drag-origin={origin || undefined}
      onMouseDown={(event) => {
        // Ignore compatibility mouse events after touch, and every control except
        // the note opener, which is also the main card drag surface.
        if (
          (event.nativeEvent as MouseEvent & { sourceCapabilities?: { firesTouchEvents: boolean } }).sourceCapabilities
            ?.firesTouchEvents
        )
          return;
        if (!canStartCardDrag(event)) return;
        listeners?.onMouseDown?.(event);
      }}
      onTouchStart={(event) => {
        if (canStartCardDrag(event)) listeners?.onTouchStart?.(event);
      }}
      onContextMenu={(event) => {
        if (!disabled && canStartCardDrag(event)) event.preventDefault();
      }}
    >
      {children({ setActivatorNodeRef })}
    </div>
  );
}

function canStartCardDrag(event: React.SyntheticEvent) {
  if (event.defaultPrevented || !(event.target instanceof Element)) return false;
  const control = event.target.closest(
    "button, a, input, textarea, select, [role='button'], [role='menu'], [contenteditable='true']",
  );
  return !control || control.matches(".kanban-card-note-open");
}

function DraggableColumn({
  id,
  name,
  disabled,
  origin,
  children,
}: {
  id: string;
  name: string;
  disabled: boolean;
  origin: boolean;
  children: (grip: GripProps) => ReactNode;
}) {
  const draggable = useDraggable({ id: `column:${id}`, disabled, data: { kind: "column", id } });
  const droppable = useDroppable({ id: `drop-column:${id}`, data: { columnId: id } });
  return (
    <section
      ref={(node) => {
        draggable.setNodeRef(node);
        droppable.setNodeRef(node);
      }}
      className="kanban-column"
      data-kanban-column-id={id}
      data-drag-origin={origin || undefined}
      aria-label={`${editorText("Колонка «")}${name}${getLanguage() === "ru" ? "»" : "”"}`}
    >
      {children(draggable)}
    </section>
  );
}

function UnassignedDrop({ id, children }: { id: string; children: ReactNode }) {
  const { setNodeRef } = useDroppable({ id });
  return (
    <div ref={setNodeRef} className="kanban-unassigned-drop">
      {children}
    </div>
  );
}
type BoardIntent =
  | { sequence: number; kind: "card"; noteId: string; columnId: string | null; beforeId: string | null }
  | { sequence: number; kind: "column"; columnId: string; beforeId: string | null };

function arrangeCard(
  board: FolderBoard,
  noteId: string,
  columnId: string | null,
  beforeId: string | null,
): FolderBoard {
  const card = board.notes.find((note) => note.id === noteId);
  if (!card) return board;
  const notes = board.notes.filter((note) => note.id !== noteId);
  const beforeIndex = beforeId
    ? notes.findIndex((note) => note.id === beforeId && note.kanbanColumnId === columnId)
    : -1;
  const target = beforeIndex >= 0 ? beforeIndex : notes.length;
  notes.splice(target, 0, { ...card, kanbanColumnId: columnId, kanbanPosition: null });
  return { ...board, notes };
}

function arrangeColumn(board: FolderBoard, columnId: string, beforeId: string | null): FolderBoard {
  const column = board.columns.find((item) => item.id === columnId);
  if (!column) return board;
  const columns = board.columns.filter((item) => item.id !== columnId);
  const index = beforeId ? columns.findIndex((item) => item.id === beforeId) : -1;
  columns.splice(index < 0 ? columns.length : index, 0, column);
  return { ...board, columns };
}

function applyIntent(board: FolderBoard, intent: BoardIntent): FolderBoard {
  return intent.kind === "card"
    ? arrangeCard(board, intent.noteId, intent.columnId, intent.beforeId)
    : arrangeColumn(board, intent.columnId, intent.beforeId);
}

function boardError(error: unknown): string {
  const code = (error as Error & { code?: string }).code;
  if (code === "NOTE_FOLDER_NAME_CONFLICT") return editorText("Папка с таким названием уже есть на этом уровне.");
  if (code === "KANBAN_LAST_COLUMN") return editorText("На доске должна остаться хотя бы одна колонка.");
  if (code === "KANBAN_COLUMN_NOT_FOUND" || code === "NOTE_FOLDER_NOT_FOUND")
    return editorText("Доска изменилась. Обновите страницу.");
  if (code === "CREATE_REGULAR_NOTE" || (error instanceof Error && error.message === "CREATE_REGULAR_NOTE"))
    return editorText("Попробуйте ещё раз.");
  if (error instanceof TypeError) return editorText("Проверьте подключение к сети и попробуйте ещё раз.");
  return error instanceof Error && error.message && error.message !== "AUTH"
    ? error.message
    : editorText("Не удалось изменить доску. Попробуйте ещё раз.");
}

export function FolderPage({ folderId, experience }: { folderId: string; experience: "desktop" | "mobile" }) {
  const controller = useJournalController();
  const source = useNoteListSource();
  const noteHref = (id: string, spaceId: string = controller.activeSpace.id) => notePathForId(id, spaceId, source);
  const {
    addKanbanColumn,
    createKanbanCard,
    deleteKanbanColumn,
    initializeFolderBoard,
    loadFolderBoard,
    moveKanbanCard,
    renameKanbanColumn,
    reorderKanbanColumn,
    saveFolderViewMode,
  } = useFolderBoard(controller.activeSpace.id);
  const folderFilterState = useFolderFilters(controller.account.accountId, folderId);
  const filters = folderFilterState.filters;
  const filtersRef = useRef(filters);
  useEffect(() => {
    filtersRef.current = filters;
  }, [filters]);
  const filtersActive = folderFiltersCount(filters) > 0;
  const [createdHiddenId, setCreatedHiddenId] = useState<string | null>(null);
  const router = useRouter();
  const retryRegularNotes = controller.retryRegularNotes;
  const folder = controller.noteFolders.find((item) => item.id === folderId);
  const readOnly = controller.activeSpace.role === "VIEWER" || folder?.area === "ARCHIVE" || !!folder?.filter;
  const directNotes = useMemo(() => {
    const filter = folder?.filter?.trim().toLowerCase();
    if (!filter) return controller.regularNotes.filter((n) => n.folderId === folderId);
    const ids = new Set(
      controller.data.references
        .filter((r) => r.kind === "tag" && hashtagMatchesQuery(r.value, filter.slice(1)))
        .map((r) => r.noteId),
    );
    return controller.regularNotes
      .filter((n) =>
        filter.startsWith("#")
          ? ids.has(n.id)
          : controller.data.notes.some(
              (item) => item.id === n.id && (item.title + " " + item.markdown).toLowerCase().includes(filter),
            ),
      )
      .map((n) => ({ ...n, folderId }));
  }, [controller.regularNotes, folderId, folder?.filter, controller.data]);
  const children = useMemo(
    () => sortedFolderChildren(controller.noteFolders, folderId),
    [controller.noteFolders, folderId],
  );
  const [viewOverride, setViewOverride] = useState<FolderViewMode | null>(null);
  const viewMode = readOnly ? "LIST" : (viewOverride ?? folder?.viewMode ?? "LIST");
  const [board, setBoard] = useState<FolderBoard | null>(null);
  const boardRef = useRef<FolderBoard | null>(null);
  const [modePending, setModePending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryOperation, setRetryOperation] = useState<(() => void) | null>(null);
  const [peekId, setPeekId] = useState<string | null>(null);
  const [peekFocusTitle, setPeekFocusTitle] = useState(false);
  const [deleteNote, setDeleteNote] = useState<KanbanCard | null>(null);
  const [deleteColumn, setDeleteColumn] = useState<KanbanColumn | null>(null);
  const [unassignedOpen, setUnassignedOpen] = useState(false);
  const [addingTo, setAddingTo] = useState<string | null>(null);
  const [newCardTitle, setNewCardTitle] = useState("");
  const [newColumnOpen, setNewColumnOpen] = useState(false);
  const newColumnTriggerRef = useRef<HTMLButtonElement>(null);
  const newUnassignedTriggerRef = useRef<HTMLButtonElement>(null);
  const [newColumnName, setNewColumnName] = useState("");
  const [activeStageIndex, setActiveStageIndex] = useState(0);
  const [renamingColumnId, setRenamingColumnId] = useState<string | null>(null);
  const [columnName, setColumnName] = useState("");
  const [busy, setBusy] = useState(false);
  const [moveCard, setMoveCard] = useState<KanbanCard | null>(null);
  const [moveDestination, setMoveDestination] = useState("root");
  const [folderAction, setFolderAction] = useState<"rename" | "move" | "new-folder" | "new-board" | null>(null);
  const [folderActionName, setFolderActionName] = useState("");
  const [folderDestination, setFolderDestination] = useState("root");
  const [folderSpaceId, setFolderSpaceId] = useState("");
  const [deleteFolderOpen, setDeleteFolderOpen] = useState(false);
  const pendingMoves = useRef<Promise<void>>(Promise.resolve());
  const pendingIntents = useRef<BoardIntent[]>([]);
  const nextIntentSequence = useRef(0);
  const nextTemporaryId = useRef(0);
  const boardGeneration = useRef(0);
  const needsCanonical = useRef(false);
  const pendingLocalMutations = useRef(0);
  const peekReturnFocus = useRef<HTMLElement | null>(null);
  const peekIdRef = useRef<string | null>(null);
  const peekNavigationPending = useRef(false);
  const folderHeadingRef = useRef<HTMLHeadingElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const peekSize = useKanbanSplitWidth(pageRef, peekId !== null);
  const peekResizingRef = useRef(false);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const stageFrameRef = useRef<number | null>(null);
  const [activeDrag, setActiveDrag] = useState<BoardDrag | null>(null);
  const [dropPreview, setDropPreview] = useState<BoardPreview | null>(null);
  const [dragColumnHeight, setDragColumnHeight] = useState(136);
  const activeDragRef = useRef<BoardDrag | null>(null);
  const dragCardRectRef = useRef<{ id: string; rect: ClientRect } | null>(null);
  const previewRef = useRef<BoardPreview | null>(null);
  const pointerRef = useRef<{ x: number; y: number } | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const suppressDragClickRef = useRef(false);
  const touchDragRef = useRef(false);
  const scrollTimeRef = useRef<number | null>(null);
  const scrollFrameRef = useRef<number | null>(null);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KanbanTouchSensor, { activationConstraint: { delay: 300, tolerance: 8 } }),
  );
  const measureBoardDraggable = useCallback((node: HTMLElement): ClientRect => {
    const snapshot = dragCardRectRef.current;
    return snapshot && node.dataset.kanbanCardId === snapshot.id
      ? snapshot.rect
      : getClientRect(node, { ignoreTransform: true });
  }, []);

  function clearError() {
    setError(null);
    setRetryOperation(null);
  }
  function reportError(action: string, cause: unknown, retry?: () => void) {
    setError(`${action}. ${boardError(cause)}`);
    setRetryOperation(retry ? () => retry : null);
  }

  const setCurrentBoard = useCallback((next: FolderBoard | null) => {
    boardGeneration.current += 1;
    boardRef.current = next;
    setBoard(next);
    if (next && peekIdRef.current && !next.notes.some((note) => note.id === peekIdRef.current)) setPeekId(null);
  }, []);
  const reconcileBoard = useCallback(async () => {
    if (pendingLocalMutations.current > 0) return false;
    const generation = boardGeneration.current;
    const canonical = await loadFolderBoard(folderId);
    if (generation !== boardGeneration.current || pendingLocalMutations.current > 0) return false;
    const replayed = pendingIntents.current.reduce(applyIntent, canonical);
    setCurrentBoard(replayed);
    return true;
  }, [folderId, setCurrentBoard]);
  const reconcileAfterQueue = useCallback(async () => {
    if (!needsCanonical.current || pendingIntents.current.length > 0) return;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        if (await reconcileBoard()) {
          needsCanonical.current = false;
          return;
        }
      } catch {
        return;
      }
      if (pendingIntents.current.length > 0) return;
    }
  }, [reconcileBoard]);

  useEffect(() => {
    peekIdRef.current = peekId;
  }, [peekId]);
  useEffect(
    () => () => {
      if (stageFrameRef.current !== null) cancelAnimationFrame(stageFrameRef.current);
      if (scrollFrameRef.current !== null) cancelAnimationFrame(scrollFrameRef.current);
      dragCleanupRef.current?.();
    },
    [],
  );
  useEffect(() => {
    if (!folder || viewMode !== "BOARD" || board || modePending) return;
    let active = true;
    void loadFolderBoard(folderId)
      .then((next) => {
        if (active) setCurrentBoard(next);
      })
      .catch((cause) => {
        if (active)
          reportError(editorText("Не удалось загрузить доску"), cause, () => {
            void loadFolderBoard(folderId)
              .then(setCurrentBoard)
              .then(clearError)
              .catch((retryCause) => reportError(editorText("Не удалось загрузить доску"), retryCause));
          });
      });
    return () => {
      active = false;
    };
  }, [board, folder, folderId, modePending, setCurrentBoard, viewMode]);

  useEffect(() => {
    if (viewMode !== "BOARD" || modePending) return;
    const refreshWhenActive = () => {
      if (document.visibilityState === "visible" && pendingIntents.current.length === 0)
        void reconcileBoard().catch(() => undefined);
    };
    const refreshAfterSave = (event: Event) => {
      const detail = (event as CustomEvent<{ id?: string; status?: string }>).detail;
      if (detail?.status !== "saved" || !boardRef.current?.notes.some((note) => note.id === detail.id)) return;
      needsCanonical.current = true;
      void reconcileAfterQueue();
      retryRegularNotes();
    };
    const refreshAfterFolderMove = (event: Event) => {
      const detail = (event as CustomEvent<{ id?: string; folderId?: string | null }>).detail;
      if (detail?.folderId === folderId || boardRef.current?.notes.some((note) => note.id === detail?.id)) {
        void pendingMoves.current.then(() => reconcileBoard()).catch(() => undefined);
      }
    };
    window.addEventListener("focus", refreshWhenActive);
    document.addEventListener("visibilitychange", refreshWhenActive);
    window.addEventListener("regular-note-outbox-state", refreshAfterSave);
    window.addEventListener("regular-note-folder-changed", refreshAfterFolderMove);
    return () => {
      window.removeEventListener("focus", refreshWhenActive);
      document.removeEventListener("visibilitychange", refreshWhenActive);
      window.removeEventListener("regular-note-outbox-state", refreshAfterSave);
      window.removeEventListener("regular-note-folder-changed", refreshAfterFolderMove);
    };
  }, [folderId, modePending, reconcileAfterQueue, reconcileBoard, retryRegularNotes, viewMode]);

  useEffect(() => {
    if (!peekId) return;
    const heading = folderHeadingRef.current;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        void controller.canLeave("navigation").then((ok) => {
          if (ok) setPeekId(null);
        });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      requestAnimationFrame(() => {
        const target = peekReturnFocus.current?.isConnected
          ? peekReturnFocus.current
          : document.querySelector<HTMLElement>(`[data-kanban-open-id="${peekId}"]`);
        (target ?? heading)?.focus();
      });
    };
  }, [peekId]);

  const boardCards = useMemo(() => {
    if (!board) return [];
    const summary = new Map(directNotes.map((note) => [note.id, note]));
    return board.notes.map((card) => ({
      ...card,
      title: summary.get(card.id)?.title ?? card.title,
    }));
  }, [board, directNotes]);
  const cardsByColumn = useMemo(() => {
    const grouped = new Map<string | null, KanbanCard[]>();
    for (const card of boardCards) {
      const siblings = grouped.get(card.kanbanColumnId) ?? [];
      siblings.push(card);
      grouped.set(card.kanbanColumnId, siblings);
    }
    return grouped;
  }, [boardCards]);
  const filterOptions = useMemo(() => folderFilterOptions(boardCards), [boardCards]);
  const visibleCards = useMemo(
    () => boardCards.filter((card) => matchesFolderFilters(card, filters)),
    [boardCards, filters],
  );
  const visibleCardIds = useMemo(() => new Set(visibleCards.map((card) => card.id)), [visibleCards]);
  const visibleCardsByColumn = useMemo(() => {
    const grouped = new Map<string | null, KanbanCard[]>();
    for (const card of visibleCards) {
      const siblings = grouped.get(card.kanbanColumnId) ?? [];
      siblings.push(card);
      grouped.set(card.kanbanColumnId, siblings);
    }
    return grouped;
  }, [visibleCards]);
  function changeFilters(next: FolderFilters) {
    clearDrag();
    folderFilterState.change(next);
  }
  function placementBeforeId(noteId: string, columnId: string | null, beforeId: string | null) {
    return columnId === null || !filtersActive
      ? beforeId
      : filteredInsertionBeforeId(
          (cardsByColumn.get(columnId) ?? []).map((card) => card.id),
          (visibleCardsByColumn.get(columnId) ?? []).map((card) => card.id),
          beforeId,
          noteId,
        );
  }
  function columnCount(columnId: string | null) {
    const total = cardsByColumn.get(columnId)?.length ?? 0;
    return filtersActive ? `${visibleCardsByColumn.get(columnId)?.length ?? 0} ${editorText("из")} ${total}` : total;
  }

  async function changeView(next: FolderViewMode) {
    if (readOnly || next === viewMode || modePending || !(await controller.canLeave())) return;
    const previous = viewMode;
    clearError();
    setViewOverride(next);
    controller.setFolderViewMode(folderId, next);
    setModePending(true);
    try {
      if (next === "BOARD") setCurrentBoard(await initializeFolderBoard(folderId));
      else await saveFolderViewMode(folderId, "LIST");
    } catch (cause) {
      setViewOverride(previous);
      controller.setFolderViewMode(folderId, previous);
      reportError(editorText("Не удалось переключить представление"), cause, () => {
        void changeView(next);
      });
    } finally {
      setModePending(false);
    }
  }

  function changeCardPlacement(noteId: string, columnId: string | null, beforeId: string | null) {
    if (readOnly) return;
    const current = boardRef.current;
    if (!current || !current.notes.some((note) => note.id === noteId)) return;
    beforeId = placementBeforeId(noteId, columnId, beforeId);
    const intent: BoardIntent = { sequence: ++nextIntentSequence.current, kind: "card", noteId, columnId, beforeId };
    pendingIntents.current.push(intent);
    const next = applyIntent(current, intent);
    setCurrentBoard(next);
    clearError();
    pendingMoves.current = pendingMoves.current
      .catch(() => undefined)
      .then(async () => {
        try {
          await moveKanbanCard(folderId, noteId, columnId, beforeId);
        } catch (cause) {
          needsCanonical.current = true;
          reportError(editorText("Не удалось переместить заметку"), cause, () =>
            changeCardPlacement(noteId, columnId, beforeId),
          );
        }
        pendingIntents.current = pendingIntents.current.filter((item) => item.sequence !== intent.sequence);
        await reconcileAfterQueue();
      });
  }

  function changeColumnOrder(columnId: string, beforeId: string | null) {
    if (readOnly) return;
    const current = boardRef.current;
    if (!current || columnId === beforeId) return;
    const intent: BoardIntent = { sequence: ++nextIntentSequence.current, kind: "column", columnId, beforeId };
    pendingIntents.current.push(intent);
    setCurrentBoard(applyIntent(current, intent));
    clearError();
    pendingMoves.current = pendingMoves.current
      .catch(() => undefined)
      .then(async () => {
        try {
          await reorderKanbanColumn(folderId, columnId, beforeId);
        } catch (cause) {
          needsCanonical.current = true;
          reportError(editorText("Не удалось переместить колонку"), cause, () => changeColumnOrder(columnId, beforeId));
        }
        pendingIntents.current = pendingIntents.current.filter((item) => item.sequence !== intent.sequence);
        await reconcileAfterQueue();
      });
  }

  function setPreview(next: BoardPreview | null) {
    const previous = previewRef.current;
    if (
      previous?.kind === next?.kind &&
      (previous?.kind !== "card" || previous.columnId === (next as Extract<BoardPreview, { kind: "card" }>).columnId) &&
      previous?.beforeId === next?.beforeId
    )
      return;
    previewRef.current = next;
    setDropPreview(next);
  }

  function columnAt(pointer: { x: number; y: number }, target: Element | null) {
    const hit = target?.closest<HTMLElement>(".kanban-column[data-kanban-column-id]");
    if (hit) return hit;
    const scroller = scrollerRef.current;
    const bounds = scroller?.getBoundingClientRect();
    if (
      !scroller ||
      !bounds ||
      pointer.y < Math.max(0, bounds.top) ||
      pointer.y > Math.min(window.innerHeight, bounds.bottom)
    )
      return null;
    // A sticky navigation bar can cover the upper edge of a long column. Keep
    // its drop target and scrolling available underneath that bar.
    return (
      [...scroller.querySelectorAll<HTMLElement>(".kanban-column[data-kanban-column-id]")].find((column) => {
        const rect = column.getBoundingClientRect();
        return pointer.x >= rect.left && pointer.x <= rect.right;
      }) ?? null
    );
  }

  function previewAt(pointer: { x: number; y: number }, drag: BoardDrag): BoardPreview | null {
    const target = document.elementFromPoint(pointer.x, pointer.y);
    if (!(target instanceof Element)) return null;
    if (drag.kind === "column" && target.closest(".kanban-column-preview")) {
      return previewRef.current?.kind === "column" ? previewRef.current : null;
    }
    if (drag.kind === "card" && target.closest(".kanban-unassigned-drop")) {
      return { kind: "card", columnId: null, beforeId: null };
    }
    const column = columnAt(pointer, target);
    if (!column) return null;
    const columnId = column.dataset.kanbanColumnId;
    if (!columnId) return null;
    if (drag.kind === "column") {
      const candidates = [
        ...(scrollerRef.current?.querySelectorAll<HTMLElement>(
          ".kanban-column[data-kanban-column-id]:not([data-drag-origin])",
        ) ?? []),
      ];
      const next = candidates.find(
        (candidate) => pointer.x < candidate.getBoundingClientRect().left + candidate.getBoundingClientRect().width / 2,
      );
      return { kind: "column", beforeId: next?.dataset.kanbanColumnId ?? null };
    }
    const list = column.querySelector<HTMLElement>(".kanban-column-cards");
    if (list && list.scrollHeight > list.clientHeight) {
      const bounds = list.getBoundingClientRect();
      const visibleTop = Math.max(0, bounds.top);
      const visibleBottom = Math.min(window.innerHeight, bounds.bottom);
      if (list.scrollTop <= 3 && pointer.y <= visibleTop + 48) {
        const first = list.querySelector<HTMLElement>(".kanban-card[data-kanban-card-id]:not([data-drag-origin])");
        return { kind: "card", columnId, beforeId: first?.dataset.kanbanCardId ?? null };
      }
      if (list.scrollHeight - list.clientHeight - list.scrollTop <= 3 && pointer.y >= visibleBottom - 48) {
        return { kind: "card", columnId, beforeId: placementBeforeId(drag.id, columnId, null) };
      }
    }
    const cards = [
      ...column.querySelectorAll<HTMLElement>(
        ".kanban-column-cards > .kanban-card[data-kanban-card-id]:not([data-drag-origin])",
      ),
    ];
    const next = cards.find(
      (card) => pointer.y < card.getBoundingClientRect().top + card.getBoundingClientRect().height / 2,
    );
    return {
      kind: "card",
      columnId,
      beforeId: placementBeforeId(drag.id, columnId, next?.dataset.kanbanCardId ?? null),
    };
  }

  function clearDrag() {
    dragCleanupRef.current?.();
    dragCleanupRef.current = null;
    activeDragRef.current = null;
    dragCardRectRef.current = null;
    pointerRef.current = null;
    touchDragRef.current = false;
    scrollTimeRef.current = null;
    setActiveDrag(null);
    setPreview(null);
    if (scrollFrameRef.current !== null) cancelAnimationFrame(scrollFrameRef.current);
    scrollFrameRef.current = null;
  }

  function scrollWhileDragging(time: number) {
    const drag = activeDragRef.current;
    const pointer = pointerRef.current;
    if (!drag || !pointer) return;
    const seconds = Math.min(32, scrollTimeRef.current === null ? 16 : time - scrollTimeRef.current) / 1000;
    scrollTimeRef.current = time;
    const scroller = scrollerRef.current;
    if (scroller) {
      const bounds = scroller.getBoundingClientRect();
      if (pointer.y >= bounds.top && pointer.y <= bounds.bottom) {
        scroller.scrollLeft +=
          kanbanEdgeVelocity(pointer.x, Math.max(0, bounds.left), Math.min(window.innerWidth, bounds.right)) * seconds;
      }
    }
    if (drag.kind === "card") {
      const target = document.elementFromPoint(pointer.x, pointer.y);
      const column = columnAt(pointer, target);
      const unassigned = target?.closest<HTMLElement>(".kanban-unassigned-drop");
      const page = target && pageRef.current?.contains(target) ? pageRef.current : null;
      // On mobile the page owns vertical scrolling; desktop lists scroll inside
      // the column. Walk actual overflow containers instead of assuming either.
      let vertical = column?.querySelector<HTMLElement>(".kanban-column-cards") ?? unassigned ?? page;
      while (vertical) {
        if (vertical.scrollHeight > vertical.clientHeight && /auto|scroll/.test(getComputedStyle(vertical).overflowY))
          break;
        vertical = vertical.parentElement;
      }
      if (vertical) {
        const bounds = vertical.getBoundingClientRect();
        const nav = pageRef.current?.querySelector<HTMLElement>(".kanban-stage-nav");
        const navRect = nav?.getBoundingClientRect();
        const navBottom =
          nav && navRect && navRect.top <= Math.max(bounds.top, parseFloat(getComputedStyle(nav).top)) + 1
            ? navRect.bottom
            : 0;
        const barBottom =
          pageRef.current?.closest(".journal-layout-mobile")?.querySelector(".mobile-bar")?.getBoundingClientRect()
            .bottom ?? 0;
        const visibleTop = Math.max(0, bounds.top, navBottom, barBottom);
        const visibleBottom = Math.min(window.innerHeight, bounds.bottom);
        vertical.scrollTop += kanbanEdgeVelocity(pointer.y, visibleTop, visibleBottom, 48, 720) * seconds;
      }
    }
    setPreview(previewAt(pointer, drag));
    scrollFrameRef.current = requestAnimationFrame(scrollWhileDragging);
  }

  function startBoardDrag(event: DragStartEvent) {
    const kind = event.active.data.current?.kind;
    const id = event.active.data.current?.id;
    if (readOnly || (kind !== "card" && kind !== "column") || typeof id !== "string") return;
    const drag: BoardDrag = { kind, id };
    const activator = event.activatorEvent;
    const touch = "touches" in activator ? (activator as TouchEvent).touches[0] : null;
    touchDragRef.current = !!touch;
    suppressDragClickRef.current = true;
    if (touch) {
      try {
        navigator.vibrate?.(10);
      } catch {
        /* Optional browser feedback. */
      }
    }
    // dnd-kit measures after onDragStart, when the placeholder has already
    // collapsed the origin. Keep the pre-projection viewport rect for this drag,
    // including remeasurements caused by the placeholder and column scrolling.
    const sourceCard =
      kind === "card" ? pageRef.current?.querySelector<HTMLElement>(`.kanban-card[data-kanban-card-id="${id}"]`) : null;
    dragCardRectRef.current = sourceCard ? { id, rect: getClientRect(sourceCard, { ignoreTransform: true }) } : null;
    activeDragRef.current = drag;
    setActiveDrag(drag);
    if (kind === "column") {
      const source = scrollerRef.current?.querySelector<HTMLElement>(`.kanban-column[data-kanban-column-id="${id}"]`);
      setDragColumnHeight(source?.getBoundingClientRect().height ?? 136);
    }
    const point = touch ?? (activator instanceof MouseEvent ? activator : null);
    if (point) {
      pointerRef.current = { x: point.clientX, y: point.clientY };
      setPreview(previewAt(pointerRef.current, drag));
    }
    const trackPointer = (move: MouseEvent) => {
      pointerRef.current = { x: move.clientX, y: move.clientY };
      setPreview(previewAt(pointerRef.current, drag));
    };
    const trackTouch = (move: TouchEvent) => {
      const point = [...move.touches].find((item) => item.identifier === touch?.identifier);
      if (point) {
        pointerRef.current = { x: point.clientX, y: point.clientY };
        setPreview(previewAt(pointerRef.current, drag));
      }
    };
    if (touch) window.addEventListener("touchmove", trackTouch, { capture: true, passive: true });
    else window.addEventListener("mousemove", trackPointer, true);
    dragCleanupRef.current = () => {
      window.removeEventListener("touchmove", trackTouch, true);
      window.removeEventListener("mousemove", trackPointer, true);
    };
    scrollFrameRef.current = requestAnimationFrame(scrollWhileDragging);
  }

  function finishBoardDrag() {
    const drag = activeDragRef.current;
    const preview = previewRef.current;
    if (drag?.kind === "card" && preview?.kind === "card" && preview.columnId === null) setUnassignedOpen(true);
    clearDrag();
    if (!drag || !preview || drag.kind !== preview.kind) return;
    const current = boardRef.current;
    if (!current) return;
    if (drag.kind === "card" && preview.kind === "card") {
      const card = current.notes.find((item) => item.id === drag.id);
      if (!card) return;
      const siblings = current.notes.filter((item) => item.kanbanColumnId === card.kanbanColumnId);
      const position = siblings.findIndex((item) => item.id === drag.id);
      if (card.kanbanColumnId === preview.columnId && (siblings[position + 1]?.id ?? null) === preview.beforeId) return;
      changeCardPlacement(drag.id, preview.columnId, preview.beforeId);
    } else if (drag.kind === "column" && preview.kind === "column") {
      const position = current.columns.findIndex((item) => item.id === drag.id);
      if ((current.columns[position + 1]?.id ?? null) === preview.beforeId) return;
      changeColumnOrder(drag.id, preview.beforeId);
    }
  }

  async function createCard(columnId: string | null) {
    if (readOnly || !newCardTitle.trim() || busy) return;
    const title = newCardTitle.trim();
    const temporaryId = `pending:${++nextTemporaryId.current}`;
    pendingLocalMutations.current += 1;
    const before = boardRef.current;
    if (before)
      setCurrentBoard({
        ...before,
        notes: [
          ...before.notes,
          { id: temporaryId, title, preview: "", kanbanColumnId: columnId, kanbanPosition: null },
        ],
      });
    setBusy(true);
    clearError();
    try {
      const note =
        columnId === null
          ? {
              ...(await createRegularNoteWithTitle(title, folderId, controller.activeSpace.id)),
              preview: "",
              tags: extractUniqueHashtags(title),
              mentions: [],
            }
          : await createKanbanCard(folderId, columnId, title);
      const current = boardRef.current;
      if (current) {
        const created = {
          id: note.id,
          title: note.title,
          preview: note.preview,
          tags: note.tags,
          mentions: note.mentions,
          kanbanColumnId: columnId,
          kanbanPosition: null,
        };
        if (!matchesFolderFilters(created, filtersRef.current)) setCreatedHiddenId(note.id);
        setCurrentBoard({
          ...current,
          notes: current.notes.some((card) => card.id === temporaryId)
            ? current.notes.map((card) => (card.id === temporaryId ? created : card))
            : [...current.notes, created],
        });
      }
      setNewCardTitle("");
      setAddingTo(null);
      if (columnId === null) {
        setUnassignedOpen(true);
        newUnassignedTriggerRef.current?.focus();
      }
      controller.retryRegularNotes();
    } catch (cause) {
      const current = boardRef.current;
      if (current) setCurrentBoard({ ...current, notes: current.notes.filter((card) => card.id !== temporaryId) });
      reportError(editorText("Не удалось создать заметку"), cause, () => {
        void createCard(columnId);
      });
    } finally {
      pendingLocalMutations.current -= 1;
      setBusy(false);
      void reconcileAfterQueue();
    }
  }

  function cardComposer(columnId: string | null, columnName?: string) {
    if (readOnly) return null;
    const key = columnId ?? "unassigned";
    const label = columnId
      ? `${editorText("Новая заметка в колонке «")}${columnName}${getLanguage() === "ru" ? "»" : "”"}`
      : editorText("Новая заметка без статуса");
    if (addingTo !== key)
      return (
        <Button type="button" variant="ghost" className="kanban-add-card" onClick={() => setAddingTo(key)}>
          <Plus aria-hidden="true" />
          {columnId ? editorText("Добавить заметку") : editorText("Добавить без статуса")}
        </Button>
      );
    const cancel = () => {
      setAddingTo(null);
      setNewCardTitle("");
      if (columnId === null) newUnassignedTriggerRef.current?.focus();
    };
    return (
      <form
        id={columnId === null ? `folder-new-unassigned-${folderId}` : undefined}
        className="kanban-inline-form"
        data-kanban-composer-id={key}
        onSubmit={(event) => {
          event.preventDefault();
          void createCard(columnId);
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null) && !newCardTitle.trim())
            setAddingTo(null);
        }}
      >
        <Input
          autoFocus
          value={newCardTitle}
          maxLength={200}
          placeholder={editorText("Название заметки")}
          onChange={(event) => setNewCardTitle(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              cancel();
            }
          }}
          disabled={busy}
          aria-label={label}
        />
        <div className="kanban-inline-actions">
          <Button type="submit" size="default" disabled={!newCardTitle.trim() || busy}>
            {editorText("Добавить")}
          </Button>
          <Button type="button" variant="ghost" size="default" onClick={cancel} disabled={busy}>
            {editorText("Отмена")}
          </Button>
        </div>
      </form>
    );
  }

  function updateActiveStage() {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const start = scroller.getBoundingClientRect().left;
    const columns = [...scroller.querySelectorAll<HTMLElement>(".kanban-column")];
    const nearest = columns.reduce(
      (best, column, index) =>
        Math.abs(column.getBoundingClientRect().left - start) < best.distance
          ? { index, distance: Math.abs(column.getBoundingClientRect().left - start) }
          : best,
      { index: 0, distance: Number.POSITIVE_INFINITY },
    );
    setActiveStageIndex(nearest.index);
  }

  function goToStage(index: number) {
    const scroller = scrollerRef.current;
    const target = scroller?.querySelectorAll<HTMLElement>(".kanban-column")[index];
    if (!scroller || !target) return;
    const left = scroller.scrollLeft + target.getBoundingClientRect().left - scroller.getBoundingClientRect().left;
    scroller.scrollTo({
      left,
      behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    });
    setActiveStageIndex(index);
  }

  function closeColumnComposer() {
    setNewColumnOpen(false);
    newColumnTriggerRef.current?.focus();
  }

  async function submitColumn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (readOnly || !newColumnName.trim() || busy) return;
    setBusy(true);
    clearError();
    try {
      const column = await addKanbanColumn(folderId, newColumnName.trim());
      const current = boardRef.current;
      if (current) setCurrentBoard({ ...current, columns: [...current.columns, column] });
      setNewColumnName("");
      closeColumnComposer();
    } catch (cause) {
      reportError(editorText("Не удалось добавить колонку"), cause);
    } finally {
      setBusy(false);
    }
  }

  async function submitColumnRename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (readOnly || !renamingColumnId || !columnName.trim() || busy) return;
    const columnId = renamingColumnId;
    const name = columnName.trim();
    pendingLocalMutations.current += 1;
    const current = boardRef.current;
    if (current)
      setCurrentBoard({
        ...current,
        columns: current.columns.map((item) => (item.id === columnId ? { ...item, name } : item)),
      });
    setRenamingColumnId(null);
    setBusy(true);
    clearError();
    try {
      const updated = await renameKanbanColumn(folderId, columnId, name);
      const latest = boardRef.current;
      if (latest)
        setCurrentBoard({
          ...latest,
          columns: latest.columns.map((item) => (item.id === updated.id ? updated : item)),
        });
    } catch (cause) {
      needsCanonical.current = true;
      setRenamingColumnId(columnId);
      setColumnName(name);
      reportError(editorText("Не удалось переименовать колонку"), cause);
    } finally {
      pendingLocalMutations.current -= 1;
      setBusy(false);
      void reconcileAfterQueue();
    }
  }

  async function confirmDeleteColumn() {
    if (readOnly || !deleteColumn || busy) return;
    setBusy(true);
    clearError();
    try {
      await deleteKanbanColumn(folderId, deleteColumn.id);
      const current = boardRef.current;
      if (current)
        setCurrentBoard({
          ...current,
          columns: current.columns.filter((item) => item.id !== deleteColumn.id),
          notes: current.notes.map((note) =>
            note.kanbanColumnId === deleteColumn.id ? { ...note, kanbanColumnId: null, kanbanPosition: null } : note,
          ),
        });
      setDeleteColumn(null);
    } catch (cause) {
      reportError(editorText("Не удалось удалить колонку"), cause);
    } finally {
      setBusy(false);
    }
  }

  async function submitFolderAction(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (readOnly || !folder || !folderAction || busy) return;
    setBusy(true);
    clearError();
    try {
      if (folderAction === "rename") await controller.renameNoteFolder(folderId, folderActionName.trim());
      else if (folderAction === "move")
        await controller.moveNoteFolder(
          folderId,
          folderSpaceId !== controller.activeSpace.id || folderDestination === "root" ? null : folderDestination,
          folderSpaceId || undefined,
        );
      else {
        const created =
          folderAction === "new-board"
            ? await controller.createBoard(folderActionName.trim(), folderId)
            : await controller.createNoteFolder(folderActionName.trim(), folderId);
        controller.setFolderExpanded(folderId, true);
        if (folderAction === "new-board") router.push(folderPath(controller.activeSpace, created.id));
      }
      setFolderAction(null);
    } catch (cause) {
      reportError(
        folderAction === "rename"
          ? editorText("Не удалось переименовать папку")
          : folderAction === "move"
            ? editorText("Не удалось переместить папку")
            : folderAction === "new-board"
              ? editorText("Не удалось создать доску")
              : editorText("Не удалось создать папку"),
        cause,
      );
    } finally {
      setBusy(false);
    }
  }

  async function confirmDeleteFolder() {
    if (readOnly || !folder || busy) return;
    setBusy(true);
    clearError();
    try {
      await controller.deleteNoteFolder(folderId, true);
      router.push(
        folder.parentId ? folderPath(controller.activeSpace, folder.parentId) : notesRootPath(controller.activeSpace),
      );
      setDeleteFolderOpen(false);
    } catch (cause) {
      reportError(editorText("Не удалось удалить папку"), cause);
    } finally {
      setBusy(false);
    }
  }

  const handlePeekDeleted = useCallback(() => {
    const id = peekIdRef.current;
    setPeekId(null);
    if (id && boardRef.current)
      setCurrentBoard({ ...boardRef.current, notes: boardRef.current.notes.filter((note) => note.id !== id) });
    retryRegularNotes();
  }, [retryRegularNotes, setCurrentBoard]);

  async function expandPeek(id: string) {
    // The Link's document-capture guard already confirmed pending media. Do not
    // ask again here while an accepted audio draft still awaits teardown.
    if (peekNavigationPending.current) return;
    peekNavigationPending.current = true;
    clearError();
    try {
      if (!(await controller.canLeave("navigation"))) {
        setError(editorText("Не удалось сохранить заметку на устройстве. Попробуйте ещё раз."));
        return;
      }
      router.push(noteHref(id));
    } catch {
      setError(editorText("Не удалось сохранить заметку на устройстве. Попробуйте ещё раз."));
    } finally {
      peekNavigationPending.current = false;
    }
  }

  function openMobileCard(card: KanbanCard) {
    router.push(noteHref(card.id));
  }

  async function openCard(card: KanbanCard, event: React.MouseEvent<HTMLElement>) {
    if (peekIdRef.current !== card.id && !(await controller.canLeave("navigation"))) return;
    if (experience === "mobile") return openMobileCard(card);
    peekReturnFocus.current = event.currentTarget;
    setPeekFocusTitle(true);
    setPeekId(card.id);
  }

  function resizePeek(event: PointerEvent<HTMLDivElement>) {
    if (!peekResizingRef.current || !pageRef.current) return;
    const bounds = pageRef.current.getBoundingClientRect();
    peekSize.resize(bounds.right - event.clientX);
  }

  function cardElement(card: KanbanCard) {
    const title = regularNoteDisplayTitle(card.title);
    const pending = card.id.startsWith("pending:");
    const siblings = visibleCardsByColumn.get(card.kanbanColumnId) ?? [];
    const position = siblings.findIndex((note) => note.id === card.id);
    return (
      <DraggableCard
        key={card.id}
        id={card.id}
        disabled={pending || readOnly}
        origin={activeDrag?.kind === "card" && activeDrag.id === card.id && dropPreview !== null}
      >
        {(grip) => (
          <>
            <div
              ref={grip.setActivatorNodeRef}
              className="kanban-card-open ym-hide-content"
              onClick={(event) => {
                if (!pending && !(event.target instanceof Element && event.target.closest("button, a")))
                  openCard(card, event);
              }}
            >
              <CardContent
                card={card}
                filters={filters}
                openId={card.id}
                disabled={pending}
                onOpen={(event) => openCard(card, event)}
                onTag={(value) => changeFilters(toggleFolderFilter(filters, "tags", value))}
                onMention={(value) => changeFilters(toggleFolderFilter(filters, "mentions", value))}
              />
            </div>
            {!pending && !readOnly && experience === "desktop" && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="kanban-card-menu"
                    aria-label={`${editorText("Действия с заметкой «")}${title}${getLanguage() === "ru" ? "»" : "”"}`}
                  >
                    <MoreHorizontal aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="kanban-action-menu" collisionPadding={8}>
                  <DropdownMenuItem
                    onSelect={async () => {
                      if (peekIdRef.current !== card.id && !(await controller.canLeave("navigation"))) return;
                      peekReturnFocus.current = document.querySelector<HTMLElement>(
                        `[data-kanban-open-id="${card.id}"]`,
                      );
                      setPeekFocusTitle(true);
                      setPeekId(card.id);
                    }}
                  >
                    <ExternalLink aria-hidden="true" />
                    {editorText("Открыть")}
                  </DropdownMenuItem>
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger>
                      <Columns3 aria-hidden="true" />
                      {editorText("Сменить колонку")}
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent className="kanban-action-menu" collisionPadding={8}>
                      <DropdownMenuItem
                        disabled={card.kanbanColumnId === null}
                        onSelect={() => changeCardPlacement(card.id, null, null)}
                      >
                        <Check aria-hidden="true" className={card.kanbanColumnId === null ? undefined : "invisible"} />
                        {editorText("Без статуса")}
                      </DropdownMenuItem>
                      {board?.columns.map((column) => (
                        <DropdownMenuItem
                          key={column.id}
                          disabled={card.kanbanColumnId === column.id}
                          onSelect={() => changeCardPlacement(card.id, column.id, null)}
                        >
                          <Check
                            aria-hidden="true"
                            className={card.kanbanColumnId === column.id ? undefined : "invisible"}
                          />
                          <span className="kanban-action-menu-label">{column.name}</span>
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                  {card.kanbanColumnId && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        disabled={position <= 0}
                        onSelect={() =>
                          changeCardPlacement(card.id, card.kanbanColumnId, siblings[position - 1]?.id ?? null)
                        }
                      >
                        <ArrowUp aria-hidden="true" />
                        {editorText("Выше")}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={position < 0 || position >= siblings.length - 1}
                        onSelect={() =>
                          changeCardPlacement(card.id, card.kanbanColumnId, siblings[position + 2]?.id ?? null)
                        }
                      >
                        <ArrowDown aria-hidden="true" />
                        {editorText("Ниже")}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={position <= 0}
                        onSelect={() => changeCardPlacement(card.id, card.kanbanColumnId, siblings[0]?.id ?? null)}
                      >
                        <ArrowUpToLine aria-hidden="true" />
                        {editorText("В начало")}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={position < 0 || position >= siblings.length - 1}
                        onSelect={() => changeCardPlacement(card.id, card.kanbanColumnId, null)}
                      >
                        <ArrowDownToLine aria-hidden="true" />
                        {editorText("В конец")}
                      </DropdownMenuItem>
                    </>
                  )}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onSelect={() => {
                      clearError();
                      setMoveCard(card);
                      setMoveDestination("root");
                    }}
                  >
                    <FolderInput aria-hidden="true" />
                    {editorText("Переместить в папку…")}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    variant="destructive"
                    onSelect={() => {
                      setDeleteNote(card);
                    }}
                  >
                    <Trash2 aria-hidden="true" />
                    {editorText("Удалить заметку")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </>
        )}
      </DraggableCard>
    );
  }

  function cardList(columnId: string | null) {
    const siblings = cardsByColumn.get(columnId) ?? [];
    const preview =
      activeDrag?.kind === "card" && dropPreview?.kind === "card" && dropPreview.columnId === columnId
        ? dropPreview
        : null;
    const dragged = activeDrag?.kind === "card" ? boardCards.find((card) => card.id === activeDrag.id) : null;
    const placeholder = dragged ? (
      <div
        key="drag-preview"
        className="kanban-card kanban-card-preview"
        style={{ height: dragCardRectRef.current?.rect.height }}
        data-testid="kanban-card-preview"
        data-preview-card-id={dragged.id}
        aria-hidden="true"
      >
        <div className="kanban-card-open ym-hide-content">
          <CardContent card={dragged} filters={filters} />
        </div>
        <CardMenuPreview />
      </div>
    ) : null;
    const rendered: ReactNode[] = [];
    for (const card of siblings) {
      if (preview?.beforeId === card.id && placeholder) rendered.push(placeholder);
      if (visibleCardIds.has(card.id)) rendered.push(cardElement(card));
    }
    if (preview && preview.beforeId === null && placeholder) rendered.push(placeholder);
    return rendered;
  }

  if (controller.regularNotesState === "loading" && !folder)
    return <div className="content-state">{editorText("Загружаем папку…")}</div>;
  if (controller.regularNotesState === "error")
    return (
      <div className="content-state">
        <p>{editorText("Не удалось загрузить папку.")}</p>
        <Button type="button" variant="link" onClick={controller.retryRegularNotes}>
          {editorText("Повторить")}
        </Button>
      </div>
    );
  if (!folder)
    return (
      <div className="content-state">
        <p>{editorText("Папка не найдена.")}</p>
        <Link href={notesRootPath(controller.activeSpace)}>{editorText("К заметкам")}</Link>
      </div>
    );

  const unassigned = cardsByColumn.get(null) ?? [];
  const previewUnassigned =
    activeDrag?.kind === "card" && dropPreview?.kind === "card" && dropPreview.columnId === null;
  const showUnassigned = unassigned.length > 0 || previewUnassigned;
  const draggedCard = activeDrag?.kind === "card" ? boardCards.find((card) => card.id === activeDrag.id) : null;
  const draggedColumn =
    activeDrag?.kind === "column" ? board?.columns.find((column) => column.id === activeDrag.id) : null;
  const draggedColumnCards = draggedColumn ? (visibleCardsByColumn.get(draggedColumn.id) ?? []) : [];
  const visibleStageIndex = Math.min(activeStageIndex, Math.max(0, (board?.columns.length ?? 1) - 1));
  const visiblePeekId = peekId && boardCards.some((card) => card.id === peekId) ? peekId : null;
  const currentColumn = board?.columns.find((item) => item.id === deleteColumn?.id);
  const deleteColumnCount = currentColumn ? (cardsByColumn.get(currentColumn.id)?.length ?? 0) : 0;
  const modalOpen = deleteColumn !== null || moveCard !== null || folderAction !== null || deleteFolderOpen;
  const excludedDestinations = descendantFolderIds(controller.noteFolders, folderId);
  const descendantNotes = controller.regularNotes.filter(
    (note) => note.folderId && excludedDestinations.has(note.folderId),
  ).length;
  const HeaderIcon = viewMode === "BOARD" ? Columns3 : Folder;
  const boardColumnCount = board?.columns.length ?? 3;
  const boardContentWidth =
    boardColumnCount * BOARD_COLUMN_WIDTH + Math.max(0, boardColumnCount - 1) * BOARD_COLUMN_GAP;

  return (
    <div
      ref={pageRef}
      className={`folder-page${visiblePeekId ? " folder-page-peeking" : ""}`}
      style={{ ...BOARD_STYLE, "--peek-width": `${peekSize.width}px` } as React.CSSProperties}
      onPointerDownCapture={() => {
        if (!activeDragRef.current) suppressDragClickRef.current = false;
      }}
      onTouchStartCapture={() => {
        if (!activeDragRef.current) suppressDragClickRef.current = false;
      }}
      onKeyDownCapture={() => {
        if (!activeDragRef.current) suppressDragClickRef.current = false;
      }}
      onClickCapture={(event) => {
        if (suppressDragClickRef.current) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      <section
        className="folder-page-main"
        aria-label={`${editorText("Папка «")}${folder.name}${getLanguage() === "ru" ? "»" : "”"}`}
      >
        <div
          className="folder-page-content"
          data-view={viewMode}
          style={{ "--board-content-width": `${boardContentWidth}px` } as React.CSSProperties}
        >
          <header className="folder-page-header">
            <div className="folder-page-heading">
              <HeaderIcon aria-hidden="true" />
              <h1 ref={folderHeadingRef} tabIndex={-1}>
                {folder.name}
              </h1>
            </div>
            <div className="folder-page-header-actions flex shrink-0 items-center gap-1">
              {!readOnly && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`${editorText("Действия с папкой «")}${folder.name}${getLanguage() === "ru" ? "»" : "”"}`}
                    >
                      <MoreHorizontal aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => void controller.createRegularNote(folderId)}>
                      {editorText("Новая заметка")}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onSelect={() => {
                        clearError();
                        setFolderActionName("");
                        setFolderAction("new-folder");
                      }}
                    >
                      {editorText("Новая папка")}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onSelect={() => {
                        clearError();
                        setFolderActionName("");
                        setFolderAction("new-board");
                      }}
                    >
                      {editorText("Новая доска")}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      onSelect={() => {
                        clearError();
                        setFolderActionName(folder.name);
                        setFolderAction("rename");
                      }}
                    >
                      {editorText("Переименовать")}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onSelect={() => {
                        clearError();
                        setFolderDestination(folder.parentId ?? "root");
                        setFolderSpaceId(controller.activeSpace.id);
                        setFolderAction("move");
                      }}
                    >
                      {editorText("Переместить…")}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      variant="destructive"
                      onSelect={() => {
                        clearError();
                        setDeleteFolderOpen(true);
                      }}
                    >
                      {editorText("Удалить папку")}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          </header>
          <DndContext
            sensors={sensors}
            measuring={{ draggable: { measure: measureBoardDraggable } }}
            autoScroll={false}
            onDragStart={startBoardDrag}
            onDragEnd={finishBoardDrag}
            onDragCancel={clearDrag}
          >
            <div className="folder-toolbar" role="group" aria-label={editorText("Управление папкой")}>
              <div className="folder-toolbar-view">
                <ToggleGroup
                  type="single"
                  value={viewMode}
                  onValueChange={(value) => {
                    if (value === "LIST" || value === "BOARD") void changeView(value);
                  }}
                  className="folder-view-toggle"
                  aria-label={editorText("Представление папки")}
                >
                  <ToggleGroupItem value="LIST" aria-label={editorText("Список")} disabled={modePending || readOnly}>
                    <List aria-hidden="true" />
                    {editorText("Список")}
                  </ToggleGroupItem>
                  <ToggleGroupItem value="BOARD" aria-label={editorText("Доска")} disabled={modePending || readOnly}>
                    <Columns3 aria-hidden="true" />
                    {editorText("Доска")}
                  </ToggleGroupItem>
                </ToggleGroup>
                {viewMode === "BOARD" && board && (
                  <FolderFiltersControl filters={filters} options={filterOptions} onChange={changeFilters} />
                )}
              </div>
              {viewMode === "BOARD" && board && !readOnly && (
                <div className="folder-toolbar-actions" role="group" aria-label={editorText("Создание на доске")}>
                  <UnassignedDrop id="drop-unassigned-toolbar">
                    <Button
                      ref={newUnassignedTriggerRef}
                      type="button"
                      variant="ghost"
                      className="folder-toolbar-control"
                      aria-expanded={addingTo === "unassigned"}
                      aria-controls={addingTo === "unassigned" ? `folder-new-unassigned-${folderId}` : undefined}
                      onClick={() => {
                        setUnassignedOpen(true);
                        setAddingTo("unassigned");
                      }}
                    >
                      <Plus aria-hidden="true" />
                      {editorText("Заметка без статуса")}
                    </Button>
                  </UnassignedDrop>
                  <Button
                    ref={newColumnTriggerRef}
                    type="button"
                    variant="ghost"
                    className="folder-toolbar-control"
                    aria-expanded={newColumnOpen}
                    aria-controls={newColumnOpen ? `folder-new-column-${folderId}` : undefined}
                    onClick={() => setNewColumnOpen(true)}
                  >
                    <Plus aria-hidden="true" />
                    {editorText("Колонка")}
                  </Button>
                </div>
              )}
            </div>
            {viewMode === "BOARD" && board && !readOnly && (newColumnOpen || addingTo === "unassigned") && (
              <div className="folder-creation-forms">
                {newColumnOpen && (
                  <form
                    id={`folder-new-column-${folderId}`}
                    className="kanban-toolbar-column-form"
                    onSubmit={(event) => void submitColumn(event)}
                  >
                    <Input
                      autoFocus
                      value={newColumnName}
                      maxLength={100}
                      placeholder={editorText("Название колонки")}
                      onChange={(event) => setNewColumnName(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Escape") {
                          event.preventDefault();
                          event.stopPropagation();
                          closeColumnComposer();
                        }
                      }}
                      aria-label={editorText("Название новой колонки")}
                    />
                    <Button type="submit" className="folder-toolbar-control" disabled={!newColumnName.trim() || busy}>
                      {editorText("Добавить")}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="folder-toolbar-icon"
                      aria-label={editorText("Отменить создание колонки")}
                      onClick={closeColumnComposer}
                    >
                      <X aria-hidden="true" />
                    </Button>
                  </form>
                )}
                {addingTo === "unassigned" && cardComposer(null)}
              </div>
            )}
            {error && !modalOpen && (
              <div className="folder-page-error" role="alert">
                <span>{error}</span>
                <Button
                  type="button"
                  variant="link"
                  onClick={() => {
                    if (retryOperation) {
                      clearError();
                      retryOperation();
                      return;
                    }
                    clearError();
                    retryRegularNotes();
                    void pendingMoves.current
                      .then(() => reconcileBoard())
                      .catch((cause) => reportError(editorText("Не удалось обновить доску"), cause));
                  }}
                >
                  {retryOperation ? editorText("Повторить") : editorText("Обновить")}
                </Button>
              </div>
            )}
            {viewMode === "LIST" ? (
              <div className="folder-list">
                {children.map((child) => (
                  <Link key={child.id} href={folderPath(controller.activeSpace, child.id)} className="folder-list-row">
                    <Folder aria-hidden="true" />
                    <span>{child.name}</span>
                    <ChevronRight aria-hidden="true" />
                  </Link>
                ))}
                {sortedNoteChildren(directNotes, folderId).map((note) => (
                  <Link
                    key={note.id}
                    href={noteHref(note.id, note.spaceId ?? controller.activeSpace.id)}
                    className="folder-list-row ym-hide-content"
                  >
                    <FileText aria-hidden="true" />
                    <span>{regularNoteDisplayTitle(note.title)}</span>
                    <ChevronRight aria-hidden="true" />
                  </Link>
                ))}
                {children.length === 0 && directNotes.length === 0 && (
                  <p className="folder-empty">{editorText("В папке пока нет заметок.")}</p>
                )}
                {!readOnly && (
                  <Button
                    type="button"
                    variant="ghost"
                    className="folder-list-add"
                    onClick={() => void controller.createRegularNote(folderId)}
                  >
                    <Plus aria-hidden="true" />
                    {editorText("Новая заметка")}
                  </Button>
                )}
              </div>
            ) : (
              <>
                {!board && !error && <p className="folder-empty">{editorText("Загружаем доску…")}</p>}
                {board && (
                  <>
                    <FolderActiveFilters filters={filters} options={filterOptions} onChange={changeFilters} />
                    {folderFilterState.error && (
                      <div className="folder-page-error" role="alert">
                        {editorText("Не удалось синхронизировать фильтры.")}
                        <Button variant="link" onClick={folderFilterState.retry}>
                          {editorText("Повторить")}
                        </Button>
                      </div>
                    )}
                    {createdHiddenId &&
                      boardCards.some((card) => card.id === createdHiddenId && !visibleCardIds.has(card.id)) && (
                        <p className="folder-filter-creation-notice" role="status">
                          {editorText("Заметка создана, но скрыта текущими фильтрами.")}
                        </p>
                      )}
                    {filtersActive && visibleCards.length === 0 && (
                      <FolderFilterEmpty onReset={() => changeFilters(EMPTY_FOLDER_FILTERS)} />
                    )}
                    {showUnassigned && (
                      <UnassignedDrop id="drop-unassigned-list">
                        <Collapsible
                          open={unassignedOpen || previewUnassigned}
                          onOpenChange={setUnassignedOpen}
                          className="kanban-unassigned"
                        >
                          <CollapsibleTrigger asChild>
                            <Button type="button" variant="ghost" className="kanban-unassigned-trigger">
                              {unassignedOpen || previewUnassigned ? (
                                <ChevronDown aria-hidden="true" />
                              ) : (
                                <ChevronRight aria-hidden="true" />
                              )}
                              {editorText("Без статуса")} <span>· {columnCount(null)}</span>
                            </Button>
                          </CollapsibleTrigger>
                          <CollapsibleContent className="kanban-unassigned-content">
                            {cardList(null)}
                            {addingTo !== "unassigned" && cardComposer(null)}
                          </CollapsibleContent>
                        </Collapsible>
                      </UnassignedDrop>
                    )}
                    {experience === "mobile" && (
                      <div className="kanban-stage-nav" aria-label={editorText("Навигация по колонкам")}>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label={editorText("Предыдущая колонка")}
                          disabled={visibleStageIndex === 0}
                          onClick={() => goToStage(visibleStageIndex - 1)}
                        >
                          <ChevronLeft aria-hidden="true" />
                        </Button>
                        <span aria-live="polite">
                          {board.columns[visibleStageIndex]?.name} · {visibleStageIndex + 1} {editorText("из")}{" "}
                          {board.columns.length}
                        </span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label={editorText("Следующая колонка")}
                          disabled={visibleStageIndex >= board.columns.length - 1}
                          onClick={() => goToStage(visibleStageIndex + 1)}
                        >
                          <ChevronRight aria-hidden="true" />
                        </Button>
                      </div>
                    )}
                    <div
                      ref={scrollerRef}
                      className="kanban-scroller"
                      data-dragging={activeDrag ? true : undefined}
                      aria-label={editorText("Колонки доски")}
                      onScroll={() => {
                        if (stageFrameRef.current !== null) return;
                        stageFrameRef.current = requestAnimationFrame(() => {
                          stageFrameRef.current = null;
                          updateActiveStage();
                        });
                      }}
                    >
                      {board.columns.map((column, index) => (
                        <Fragment key={column.id}>
                          {activeDrag?.kind === "column" &&
                            dropPreview?.kind === "column" &&
                            dropPreview.beforeId === column.id && (
                              <div
                                className="kanban-column-preview"
                                style={{ minHeight: dragColumnHeight }}
                                data-testid="kanban-column-preview"
                                aria-hidden="true"
                              >
                                <strong>{board.columns.find((item) => item.id === activeDrag.id)?.name}</strong>
                              </div>
                            )}
                          <DraggableColumn
                            id={column.id}
                            name={column.name}
                            disabled={experience !== "desktop" || readOnly}
                            origin={
                              activeDrag?.kind === "column" && activeDrag.id === column.id && dropPreview !== null
                            }
                          >
                            {(grip) => (
                              <>
                                <div className="kanban-column-heading">
                                  {experience === "desktop" && !readOnly && (
                                    <NavigationTooltip label={editorText("Перетащить колонку")} side="top">
                                      <span
                                        ref={grip.setActivatorNodeRef}
                                        className="kanban-column-grip"
                                        {...grip.attributes}
                                        onMouseDown={(event) => grip.listeners?.onMouseDown?.(event)}
                                        tabIndex={-1}
                                        aria-label={editorText("Перетащить колонку")}
                                      >
                                        <GripVertical size={16} aria-hidden="true" />
                                      </span>
                                    </NavigationTooltip>
                                  )}
                                  {renamingColumnId === column.id ? (
                                    <form onSubmit={submitColumnRename} className="kanban-inline-form">
                                      <Input
                                        autoFocus
                                        value={columnName}
                                        maxLength={100}
                                        onChange={(event) => setColumnName(event.target.value)}
                                        onKeyDown={(event) => {
                                          if (event.key === "Escape") {
                                            event.preventDefault();
                                            event.stopPropagation();
                                            setRenamingColumnId(null);
                                          }
                                        }}
                                        aria-label={editorText("Название колонки")}
                                      />
                                    </form>
                                  ) : (
                                    <NavigationTooltip label={column.name} side="top">
                                      <h2>
                                        {column.name} <span>· {columnCount(column.id)}</span>
                                      </h2>
                                    </NavigationTooltip>
                                  )}
                                  {!readOnly && (
                                    <DropdownMenu>
                                      <DropdownMenuTrigger asChild>
                                        <Button
                                          type="button"
                                          variant="ghost"
                                          size="icon"
                                          aria-label={`${editorText("Действия с колонкой «")}${column.name}${getLanguage() === "ru" ? "»" : "”"}`}
                                        >
                                          <MoreHorizontal aria-hidden="true" />
                                        </Button>
                                      </DropdownMenuTrigger>
                                      <DropdownMenuContent
                                        align="end"
                                        className="kanban-action-menu"
                                        collisionPadding={8}
                                        onCloseAutoFocus={(event) => {
                                          // The menu focus trap can intercept the composer's mount autofocus.
                                          // Transfer focus after the trap has been removed instead of to the trigger.
                                          if (addingTo === column.id) {
                                            event.preventDefault();
                                            requestAnimationFrame(() =>
                                              pageRef.current
                                                ?.querySelector<HTMLInputElement>(
                                                  `[data-kanban-composer-id="${column.id}"] input`,
                                                )
                                                ?.focus(),
                                            );
                                          }
                                        }}
                                      >
                                        <DropdownMenuItem disabled={busy} onSelect={() => setAddingTo(column.id)}>
                                          <Plus aria-hidden="true" />
                                          {editorText("Добавить заметку")}
                                        </DropdownMenuItem>
                                        <DropdownMenuItem
                                          onSelect={() => {
                                            setColumnName(column.name);
                                            setRenamingColumnId(column.id);
                                          }}
                                        >
                                          <Pencil aria-hidden="true" />
                                          {editorText("Переименовать")}
                                        </DropdownMenuItem>
                                        <DropdownMenuItem
                                          disabled={index === 0}
                                          onSelect={() =>
                                            changeColumnOrder(column.id, board?.columns[index - 1]?.id ?? null)
                                          }
                                        >
                                          <ArrowLeft aria-hidden="true" />
                                          {editorText("Сдвинуть влево")}
                                        </DropdownMenuItem>
                                        <DropdownMenuItem
                                          disabled={index === board.columns.length - 1}
                                          onSelect={() =>
                                            changeColumnOrder(column.id, board?.columns[index + 2]?.id ?? null)
                                          }
                                        >
                                          <ArrowRight aria-hidden="true" />
                                          {editorText("Сдвинуть вправо")}
                                        </DropdownMenuItem>
                                        <DropdownMenuSeparator />
                                        <DropdownMenuItem
                                          variant="destructive"
                                          onSelect={() => {
                                            clearError();
                                            if (board.columns.length <= 1)
                                              setError(editorText("На доске должна остаться хотя бы одна колонка."));
                                            else setDeleteColumn(column);
                                          }}
                                        >
                                          <Trash2 aria-hidden="true" />
                                          {editorText("Удалить колонку")}
                                        </DropdownMenuItem>
                                      </DropdownMenuContent>
                                    </DropdownMenu>
                                  )}
                                </div>
                                <div className="kanban-column-cards">
                                  {cardList(column.id)}
                                  {!filtersActive && boardCards.length === 0 && index === 0 && (
                                    <p className="kanban-first-card-hint">
                                      {editorText("Добавьте первую заметку — она останется доступной и в списке.")}
                                    </p>
                                  )}
                                </div>
                                {cardComposer(column.id, column.name)}
                              </>
                            )}
                          </DraggableColumn>
                        </Fragment>
                      ))}
                      {activeDrag?.kind === "column" &&
                        dropPreview?.kind === "column" &&
                        dropPreview.beforeId === null && (
                          <div
                            className="kanban-column-preview"
                            style={{ minHeight: dragColumnHeight }}
                            data-testid="kanban-column-preview"
                            aria-hidden="true"
                          >
                            <strong>{board.columns.find((item) => item.id === activeDrag.id)?.name}</strong>
                          </div>
                        )}
                    </div>
                    {typeof document !== "undefined" &&
                      createPortal(
                        <DragOverlay dropAnimation={null} style={{ ...BOARD_STYLE, pointerEvents: "none" }}>
                          {draggedCard && (
                            <div
                              className="kanban-card kanban-card-overlay ym-hide-content"
                              data-touch-drag={touchDragRef.current || undefined}
                              style={{ width: dragCardRectRef.current?.rect.width }}
                            >
                              <div className="kanban-card-open">
                                <CardContent card={draggedCard} filters={filters} />
                              </div>
                              <CardMenuPreview />
                            </div>
                          )}
                          {draggedColumn && (
                            <div
                              className="kanban-column kanban-column-overlay ym-hide-content"
                              style={{ height: dragColumnHeight }}
                            >
                              <div className="kanban-column-heading">
                                <GripVertical size={16} aria-hidden="true" />
                                <h2>
                                  {draggedColumn.name} <span>· {columnCount(draggedColumn.id)}</span>
                                </h2>
                              </div>
                              <div className="kanban-column-cards">
                                {draggedColumnCards.slice(0, 5).map((card) => (
                                  <div key={card.id} className="kanban-card">
                                    <div className="kanban-card-open">
                                      <CardContent card={card} filters={filters} />
                                    </div>
                                    <CardMenuPreview />
                                  </div>
                                ))}
                                {draggedColumnCards.length > 5 && (
                                  <span className="kanban-column-overlay-more">
                                    {editorText("Ещё")} {draggedColumnCards.length - 5}
                                  </span>
                                )}
                              </div>
                            </div>
                          )}
                        </DragOverlay>,
                        document.body,
                      )}
                  </>
                )}
              </>
            )}
          </DndContext>
        </div>
      </section>
      {visiblePeekId && experience === "desktop" && (
        <>
          <div
            className="folder-peek-resizer"
            role="separator"
            tabIndex={0}
            aria-label={editorText("Ширина панели заметки")}
            aria-orientation="vertical"
            aria-valuemin={peekSize.minimum}
            aria-valuemax={peekSize.maximum}
            aria-valuenow={peekSize.width}
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              peekResizingRef.current = true;
              event.currentTarget.setPointerCapture(event.pointerId);
              event.preventDefault();
            }}
            onPointerMove={resizePeek}
            onPointerUp={(event) => {
              peekResizingRef.current = false;
              if (event.currentTarget.hasPointerCapture(event.pointerId))
                event.currentTarget.releasePointerCapture(event.pointerId);
            }}
            onLostPointerCapture={() => {
              peekResizingRef.current = false;
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                event.preventDefault();
                peekSize.resizeBy(event.key === "ArrowLeft" ? 24 : -24);
              }
            }}
            onDoubleClick={peekSize.reset}
          />
          <aside
            className="folder-side-peek"
            data-editor-scroll-container="true"
            role="complementary"
            aria-label={editorText("Редактор заметки")}
          >
            <div className="folder-side-peek-toolbar">
              <Button variant="ghost" size="default" asChild>
                <Link
                  href={noteHref(visiblePeekId)}
                  onClick={(event) => {
                    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                    event.preventDefault();
                    void expandPeek(visiblePeekId);
                  }}
                >
                  <Maximize2 data-icon="inline-start" aria-hidden="true" />
                  {editorText("Раскрыть")}
                </Link>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={editorText("Закрыть")}
                onClick={() => {
                  void controller.canLeave("navigation").then((ok) => {
                    if (ok) setPeekId(null);
                  });
                }}
              >
                <X aria-hidden="true" />
              </Button>
            </div>
            {controller.renderNote(visiblePeekId, handlePeekDeleted, peekFocusTitle, () => setPeekFocusTitle(false))}
          </aside>
        </>
      )}
      {deleteNote && controller.account.accountId && (
        <DeleteRegularNoteButton
          id={deleteNote.id}
          title={deleteNote.title}
          account={controller.account}
          open
          onOpenChange={(open) => {
            if (!open) setDeleteNote(null);
          }}
          onDeleted={() => {
            if (peekId === deleteNote.id) setPeekId(null);
            const current = boardRef.current;
            if (current)
              setCurrentBoard({ ...current, notes: current.notes.filter((note) => note.id !== deleteNote.id) });
            setDeleteNote(null);
            controller.retryRegularNotes();
          }}
        />
      )}
      <AlertDialog
        open={deleteColumn !== null}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setDeleteColumn(null);
            clearError();
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {editorText("Удалить колонку «")}
              {deleteColumn?.name}
              {getLanguage() === "ru" ? "»" : "”"}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {deleteColumnCount > 0
                ? `${editorText("В колонке")} ${deleteColumnCount} ${editorText("заметок. Они останутся в папке и перейдут в «Без статуса».")}`
                : editorText("Колонка пуста и будет удалена.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {error && (
            <p className="folder-page-error" role="alert">
              {error}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{editorText("Отмена")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={busy}
              onClick={(event) => {
                event.preventDefault();
                void confirmDeleteColumn();
              }}
            >
              {editorText("Удалить колонку")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <Dialog
        open={moveCard !== null}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setMoveCard(null);
            clearError();
          }
        }}
      >
        <DialogContent aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>{editorText("Переместить заметку")}</DialogTitle>
          </DialogHeader>
          <Select value={moveDestination} onValueChange={setMoveDestination}>
            <SelectTrigger aria-label={editorText("Папка назначения")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="root">{editorText("Без папки")}</SelectItem>
              {controller.noteFolders
                .filter((item) => (item.area ?? "NOTES") === "NOTES" && item.id !== folderId)
                .map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.name}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
          {error && (
            <p className="folder-page-error" role="alert">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setMoveCard(null);
                clearError();
              }}
            >
              {editorText("Отмена")}
            </Button>
            <Button
              type="button"
              disabled={busy}
              onClick={() => {
                if (!moveCard) return;
                setBusy(true);
                clearError();
                void controller
                  .moveRegularNote(moveCard.id, moveDestination === "root" ? null : moveDestination)
                  .then(() => {
                    const current = boardRef.current;
                    if (current)
                      setCurrentBoard({ ...current, notes: current.notes.filter((note) => note.id !== moveCard.id) });
                    if (peekId === moveCard.id) setPeekId(null);
                    setMoveCard(null);
                  })
                  .catch((cause) => reportError(editorText("Не удалось переместить заметку в папку"), cause))
                  .finally(() => setBusy(false));
              }}
            >
              {editorText("Переместить")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={folderAction !== null}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setFolderAction(null);
            clearError();
          }
        }}
      >
        <DialogContent aria-describedby={undefined}>
          <form onSubmit={(event) => void submitFolderAction(event)}>
            <DialogHeader>
              <DialogTitle>
                {folderAction === "rename"
                  ? editorText("Переименовать папку")
                  : folderAction === "move"
                    ? editorText("Переместить папку")
                    : folderAction === "new-board"
                      ? editorText("Новая доска")
                      : editorText("Новая папка")}
              </DialogTitle>
            </DialogHeader>
            {folderAction === "move" ? (
              <div className="space-y-4 py-4">
                {controller.spaces.length > 1 && (
                  <div className="space-y-2">
                    <Label htmlFor="folder-move-space">{editorText("Пространство")}</Label>
                    <Select
                      value={folderSpaceId}
                      onValueChange={(value) => {
                        setFolderSpaceId(value);
                        setFolderDestination("root");
                      }}
                    >
                      <SelectTrigger id="folder-move-space" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {controller.spaces
                          .filter((space) => space.role !== "VIEWER")
                          .map((space) => (
                            <SelectItem key={space.id} value={space.id}>
                              {space.name}
                            </SelectItem>
                          ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
                <div className="space-y-2">
                  <Label htmlFor="folder-move-destination">{editorText("Папка назначения")}</Label>
                  <Select value={folderDestination} onValueChange={setFolderDestination}>
                    <SelectTrigger id="folder-move-destination" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="root">{editorText("Без папки")}</SelectItem>
                      {controller.noteFolders
                        .filter(
                          (item) =>
                            folderSpaceId === controller.activeSpace.id &&
                            (item.area ?? "NOTES") === "NOTES" &&
                            !excludedDestinations.has(item.id),
                        )
                        .map((item) => (
                          <SelectItem key={item.id} value={item.id}>
                            {item.name}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            ) : (
              <Input
                autoFocus
                value={folderActionName}
                maxLength={200}
                onChange={(event) => setFolderActionName(event.target.value)}
                aria-label={editorText("Название папки")}
              />
            )}
            {error && (
              <p className="folder-page-error" role="alert">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setFolderAction(null);
                  clearError();
                }}
              >
                {editorText("Отмена")}
              </Button>
              <Button type="submit" disabled={busy || (folderAction !== "move" && !folderActionName.trim())}>
                {folderAction === "move"
                  ? editorText("Переместить")
                  : folderAction === "rename"
                    ? editorText("Сохранить")
                    : editorText("Создать")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <AlertDialog
        open={deleteFolderOpen}
        onOpenChange={(open) => {
          if (!busy) {
            setDeleteFolderOpen(open);
            if (!open) clearError();
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {editorText("Удалить папку «")}
              {folder.name}
              {getLanguage() === "ru" ? "»" : "”"}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {editorText("В папке")} {descendantNotes} {editorText("заметок и")}{" "}
              {Math.max(0, excludedDestinations.size - 1)} {editorText("вложенных папок.")}{" "}
              {editorText("Заметки будут перемещены в Корзину. Папки будут удалены.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {error && (
            <p className="folder-page-error" role="alert">
              {error}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{editorText("Отмена")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={busy}
              onClick={(event) => {
                event.preventDefault();
                void confirmDeleteFolder();
              }}
            >
              {editorText("Удалить")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
