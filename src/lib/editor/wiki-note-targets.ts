import type { Folder, Note } from "@/model";
import { dateKeySchema } from "@/lib/date";
import { normalizeWikiLinkTarget } from "@/lib/wiki-links";

const normalizedPath = (path: readonly string[]) => path.map(normalizeWikiLinkTarget).join("/");
const MAX_WIKI_TITLE_LENGTH = 200;

// KakDela getConnectionBindings excludes templates and unavailable targets.
// The local snapshot already scopes notes to the current workspace.
export function availableWikiTarget(note: Note) {
  return !note.deletedAt && !note.day && note.area !== "templates";
}

export type WikiNoteTarget = { id: string; title: string; path: string[] };

function parseTarget(target: string) {
  const parts = target
    .replace(/\.md$/i, "")
    .split("/")
    .map((part) => part.trim());
  if (parts.some((part) => !part || part === "." || part === "..")) return;
  return { title: parts.at(-1)!, path: parts.slice(0, -1) };
}

export function localWikiTargets(notes: readonly Note[], folders: readonly Folder[], { includeArchived = false } = {}) {
  const byId = new Map(folders.filter((folder) => folder.filter === null).map((folder) => [folder.id, folder]));
  const paths = new Map<string, string[]>();
  function folderPath(id: string | null) {
    if (!id) return [];
    const cached = paths.get(id);
    if (cached) return cached;
    const path: string[] = [];
    const visited = new Set<string>();
    let folder = byId.get(id);
    while (folder && !visited.has(folder.id)) {
      visited.add(folder.id);
      path.unshift(folder.name);
      folder = folder.parentId ? byId.get(folder.parentId) : undefined;
    }
    paths.set(id, path);
    return path;
  }

  const titles = new Map<string, number>();
  const regularNotes = notes.filter(
    (note) =>
      !note.deletedAt &&
      !note.day &&
      (note.area === "notes" || (includeArchived && note.area === "archive")) &&
      note.title.trim(),
  );
  for (const note of regularNotes) {
    const key = normalizeWikiLinkTarget(note.title);
    titles.set(key, (titles.get(key) ?? 0) + 1);
  }
  const candidates = regularNotes.map(({ id, title: rawTitle, folderId }) => {
    const title = rawTitle.trim();
    const path = folderPath(folderId);
    const key = normalizeWikiLinkTarget(title);
    const dateTitle = dateKeySchema.safeParse(title).success;
    const qualified = (titles.get(key) ?? 0) > 1 || dateTitle;
    const value = qualified && path.length ? [...path, title].join("/") : dateTitle ? `${title}.md` : title;
    return { id, title, path, key, value };
  });

  return {
    folderPath,
    candidates,
    search(query: string) {
      if (dateKeySchema.safeParse(query.trim()).success) return [];
      const key = normalizeWikiLinkTarget(query);
      const rank = (value: string) => (value === key ? 0 : value.startsWith(key) ? 1 : 2);
      return candidates
        .filter(
          (candidate) =>
            candidate.key.includes(key) ||
            normalizedPath([...candidate.path, candidate.title]).includes(key) ||
            normalizeWikiLinkTarget(candidate.value).includes(key),
        )
        .sort(
          (left, right) =>
            rank(left.key) - rank(right.key) ||
            left.title.localeCompare(right.title, "ru-RU") ||
            left.id.localeCompare(right.id),
        )
        .slice(0, 12)
        .map(({ id, title, path, value }) => ({ id, label: title, value, context: path.join(" / ") || undefined }));
    },
    matches(target: string, targetId?: string): WikiNoteTarget[] {
      if (targetId) {
        const note = notes.find((item) => item.id === targetId && availableWikiTarget(item));
        return note ? [{ id: note.id, title: note.title, path: folderPath(note.folderId) }] : [];
      }
      const route = parseTarget(target);
      if (!route) return [];
      const title = normalizeWikiLinkTarget(route.title);
      const path = normalizedPath(route.path);
      return candidates.filter(
        (candidate) => candidate.key === title && (!path || normalizedPath(candidate.path) === path),
      );
    },
    destination(target: string, sourceFolderId: string | null) {
      const route = parseTarget(target);
      if (!route || route.title.length > MAX_WIKI_TITLE_LENGTH) return;
      if (!route.path.length)
        return { title: route.title, folderId: sourceFolderId && byId.has(sourceFolderId) ? sourceFolderId : null };
      const path = normalizedPath(route.path);
      const matches = [...byId.values()].filter((candidate) => normalizedPath(folderPath(candidate.id)) === path);
      if (matches.length === 1) return { title: route.title, folderId: matches[0]!.id };
    },
  };
}
