"use client";

import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { type ClientNoteFolder } from "@/lib/client/note-folders";

export function useFolderExpansion(
  accountId: string | undefined,
  saveFolderExpansion: (id: string, expanded: boolean) => Promise<void>,
) {
  const [stored, setStored] = useState<{ owner?: string; folders: ClientNoteFolder[] }>({ folders: [] });
  const [error, setError] = useState<{ owner?: string; message: string } | null>(null);
  const scopeRef = useRef({
    owner: accountId,
    active: true,
    revision: 0,
    changed: new Map<string, number>(),
    pending: new Map<string, Promise<void>>(),
  });
  useLayoutEffect(() => {
    const scope = {
      owner: accountId,
      active: true,
      revision: 0,
      changed: new Map<string, number>(),
      pending: new Map<string, Promise<void>>(),
    };
    scopeRef.current = scope;
    return () => {
      scope.active = false;
    };
  }, [accountId]);

  const setFolders = useCallback(
    (update: React.SetStateAction<ClientNoteFolder[]>) => {
      if (!scopeRef.current.active || scopeRef.current.owner !== accountId) return;
      setStored((current) => ({
        owner: accountId,
        folders: typeof update === "function" ? update(current.owner === accountId ? current.folders : []) : update,
      }));
    },
    [accountId],
  );

  // Capture the revision when a read starts, so an older response cannot undo a click.
  const beginLoad = useCallback(() => {
    const scope = scopeRef.current;
    const revision = scope.revision;
    const pendingAtStart = new Set(scope.pending.keys());
    return (loaded: ClientNoteFolder[]) =>
      setFolders((current) => {
        if (!scope.active) return current;
        const byId = new Map(current.map((folder) => [folder.id, folder]));
        return loaded.map((folder) =>
          pendingAtStart.has(folder.id) ||
          scope.pending.has(folder.id) ||
          (scope.changed.get(folder.id) ?? 0) > revision
            ? { ...folder, expanded: byId.get(folder.id)?.expanded ?? folder.expanded }
            : folder,
        );
      });
  }, [setFolders]);

  const setExpanded = useCallback(
    (folderId: string, expanded: boolean) => {
      const scope = scopeRef.current;
      const revision = ++scope.revision;
      scope.changed.set(folderId, revision);
      setError(null);
      setFolders((current) => current.map((folder) => (folder.id === folderId ? { ...folder, expanded } : folder)));
      // Preserve click order within a folder; unrelated folders save independently.
      const write = (scope.pending.get(folderId) ?? Promise.resolve())
        .then(async () => {
          if (!scope.active) return;
          try {
            await saveFolderExpansion(folderId, expanded);
          } catch {
            if (scope.active && scope.changed.get(folderId) === revision) {
              setError({ owner: scope.owner, message: "FOLDER_EXPANSION_SAVE_FAILED" });
            }
          }
        })
        .finally(() => {
          if (scope.pending.get(folderId) === write) scope.pending.delete(folderId);
        });
      scope.pending.set(folderId, write);
    },
    [setFolders, saveFolderExpansion],
  );

  return {
    folders: stored.owner === accountId ? stored.folders : [],
    setFolders,
    beginLoad,
    setExpanded,
    error: error?.owner === accountId ? (error?.message ?? null) : null,
  };
}
