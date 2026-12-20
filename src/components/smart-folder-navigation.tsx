"use client";
import { editorText } from "@/i18n";
import { Link } from "@/navigation";
import { usePathname } from "@/navigation";
import { useState } from "react";
import { Archive, Clock, Files, Trash2 } from "lucide-react";
import { SidebarSection } from "@/components/sidebar-section";
import { SMART_FOLDERS } from "@/lib/smart-folders";
import { NOTE_TREE_DRAG_TYPE, readDraggedTreeItem } from "@/lib/client/note-tree-drag";
const icons = { recent: Clock, archive: Archive, templates: Files, trash: Trash2 };

export function SmartFolderNavigation({
  routePrefix = "",
  readOnly = false,
  onNavigate,
  onMoveNote,
  onMoveFolder,
  activeId,
  preferenceKey = "kakdela:sidebar:smart-expanded",
}: {
  routePrefix?: string;
  account?: import("@/navigation").LibraryScope;
  readOnly?: boolean;
  onNavigate?(): void;
  onMoveNote?(id: string, destination: string | null): Promise<void>;
  onMoveFolder?(id: string, destination: string | null): Promise<unknown>;
  activeId?: string | null;
  preferenceKey?: string;
}) {
  const pathname = usePathname();
  const [error, setError] = useState<string | null>(null);
  const [target, setTarget] = useState<string | null>(null);
  return (
    <SidebarSection name={editorText("Умные папки")} preferenceKey={preferenceKey}>
      <div className="py-1">
        {SMART_FOLDERS.map((folder) => {
          const Icon = icons[folder.id];
          const href = `${routePrefix}/smart/${folder.id}`;
          const active = activeId === undefined ? pathname === href : activeId === folder.id;
          const acceptsDrop = !readOnly && (folder.id === "archive" || folder.id === "templates");
          return (
            <Link
              key={folder.id}
              href={href}
              onClick={onNavigate}
              draggable={false}
              aria-current={active ? "page" : undefined}
              className={`smart-folder-link sidebar-navigation-link focus-visible:focus-indicator${active ? " active" : ""}${target === folder.id ? " drop-target" : ""}`}
              onDragOver={(event) => {
                if (acceptsDrop && event.dataTransfer.types.includes(NOTE_TREE_DRAG_TYPE)) {
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                  setTarget(folder.id);
                }
              }}
              onDragLeave={() => setTarget(null)}
              onDrop={(event) => {
                event.preventDefault();
                setTarget(null);
                const item = readDraggedTreeItem(event.dataTransfer);
                if (!item || !acceptsDrop) return;
                setError(null);
                const operation = item.kind === "note" ? onMoveNote : onMoveFolder;
                void operation?.(item.id, folder.id).catch((cause) =>
                  setError(cause instanceof Error ? cause.message : editorText("Не удалось переместить.")),
                );
              }}
            >
              <Icon className="size-4" aria-hidden="true" />
              {folder.title}
            </Link>
          );
        })}
      </div>
      {error && (
        <p className="px-3 text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
    </SidebarSection>
  );
}
