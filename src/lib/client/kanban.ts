import { editorText } from "@/i18n";
import type { KanbanCardMention, KanbanCardTag } from "@/lib/kanban";

export type FolderViewMode = "LIST" | "BOARD";

export interface KanbanColumn {
  id: string;
  name: string;
  position: string | number;
}

export interface KanbanCard {
  id: string;
  title: string;
  preview: string;
  // Optimistic cards have no indexed content yet.
  tags?: KanbanCardTag[];
  mentions?: KanbanCardMention[];
  kanbanColumnId: string | null;
  kanbanPosition: string | number | null;
}

export interface FolderBoard {
  folderId: string;
  viewMode: FolderViewMode;
  initialized: boolean;
  columns: KanbanColumn[];
  notes: KanbanCard[];
}

import { useMemo } from "react";
import { local, uuid } from "@/platform";
import { summary } from "./regular-notes";
import { createKanbanPreview } from "@/lib/kanban-preview";
import { extractUniqueHashtags } from "@/lib/hashtags";
import { findMentions } from "@/lib/mentions";
import type { BoardAction, Note } from "@/model";

function card(note: Note, ws: string) {
  return {
    ...summary(note, ws),
    preview: createKanbanPreview(note.markdown),
    tags: extractUniqueHashtags(note.title + "\n" + note.markdown),
    mentions: [
      ...new Map(
        findMentions(note.markdown).map((m) => [m.normalized, { identity: "text:" + m.normalized, display: m.value }]),
      ).values(),
    ],
  };
}

export function useFolderBoard(ws: string) {
  return useMemo(() => {
    async function loadFolderBoard(folderId: string): Promise<FolderBoard> {
      const data = await local.snapshot(ws);
      const folder = data.folders.find((f) => f.id === folderId);
      if (!folder) throw Error(editorText("Папка не найдена."));
      const columns = (data.columns ?? []).filter((c) => c.folderId === folderId);
      const positions = new Map(data.positions?.map((p) => [p.id, p]));
      const notes = data.notes
        .filter((n) => !n.deletedAt && n.folderId === folderId)
        .map((n) => {
          const p = positions.get(n.id);
          return {
            ...card(n, ws),
            kanbanColumnId: p?.kanbanColumnId ?? null,
            kanbanPosition: p?.kanbanPosition ?? null,
          };
        })
        .sort(
          (a, b) =>
            (a.kanbanPosition ?? Infinity) - (b.kanbanPosition ?? Infinity) ||
            a.title.localeCompare(b.title) ||
            a.id.localeCompare(b.id),
        );
      return { folderId, viewMode: folder.viewMode ?? "LIST", initialized: !!columns.length, columns, notes };
    }
    const saveFolderViewMode = (id: string, viewMode: FolderViewMode) =>
      local.mutate(ws, { kind: "folderView", id, viewMode });
    const run = (folderId: string, action: BoardAction) => local.mutate(ws, { kind: "kanban", folderId, action });
    async function column(folder: string, id: string, name: string, kind: "addColumn" | "renameColumn") {
      await run(folder, { kind, id, name });
      return (await loadFolderBoard(folder)).columns.find((c) => c.id === id)!;
    }
    return {
      loadFolderBoard,
      saveFolderViewMode,
      async initializeFolderBoard(id: string) {
        await saveFolderViewMode(id, "BOARD");
        return loadFolderBoard(id);
      },
      addKanbanColumn: (folder: string, name: string) => column(folder, uuid(), name, "addColumn"),
      renameKanbanColumn: (folder: string, id: string, name: string) => column(folder, id, name, "renameColumn"),
      reorderKanbanColumn: (folder: string, id: string, beforeId: string | null) =>
        run(folder, { kind: "orderColumn", id, beforeId }),
      deleteKanbanColumn: (folder: string, id: string) => run(folder, { kind: "deleteColumn", id }),
      async createKanbanCard(folder: string, columnId: string, title: string) {
        const id = uuid();
        await run(folder, { kind: "createCard", id, columnId, title });
        return card((await local.snapshot(ws)).notes.find((n) => n.id === id)!, ws);
      },
      moveKanbanCard: (folder: string, id: string, columnId: string | null, beforeId: string | null) =>
        run(folder, { kind: "moveCard", id, columnId, beforeId }),
    };
  }, [ws]);
}
