"use client";
import { useCallback, useState } from "react";
import { EMPTY_FOLDER_FILTERS, folderFiltersSchema, type FolderFilters } from "@/lib/folder-filters";
function cached(key: string): FolderFilters {
  try {
    return folderFiltersSchema.parse(JSON.parse(localStorage.getItem(key) ?? "null"));
  } catch {
    return EMPTY_FOLDER_FILTERS;
  }
}
export function useFolderFilters(userId: string, folderId: string) {
  const key = `kakdela:folder-filters:${userId}:${folderId}`;
  const [state, setState] = useState(() => ({ key, filters: cached(key), error: false }));
  const change = useCallback(
    (filters: FolderFilters) => {
      const next = folderFiltersSchema.parse(filters);
      try {
        localStorage.setItem(key, JSON.stringify(next));
        setState({ key, filters: next, error: false });
      } catch {
        setState({ key, filters: next, error: true });
      }
    },
    [key],
  );
  return {
    filters: state.key === key ? state.filters : EMPTY_FOLDER_FILTERS,
    change,
    error: state.key === key && state.error,
    retry: () => change(state.filters),
  };
}
