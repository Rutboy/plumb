import { z } from "zod";
export const NOTE_TREE_DRAG_TYPE = "application/x-kakdela-note-tree";
const itemSchema = z.object({ kind: z.enum(["note", "folder"]), id: z.uuid() }).strict();
export type DraggedTreeItem = z.infer<typeof itemSchema>;
export function readDraggedTreeItem(transfer: DataTransfer): DraggedTreeItem | null {
  try {
    return itemSchema.parse(JSON.parse(transfer.getData(NOTE_TREE_DRAG_TYPE)));
  } catch {
    return null;
  }
}
