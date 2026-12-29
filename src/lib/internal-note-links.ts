import { parseDateKey, type DateKey } from "@/lib/date";
import { regularNoteIdSchema, type RegularNoteId } from "@/lib/regular-note";
import { spaceIdSchema } from "@/lib/space";
import { notePathForId } from "@/lib/app-view";

export type InternalNoteLink =
  | { kind: "journal"; date: DateKey; href: string; label: string; workspace?: string }
  | { kind: "note"; id: RegularNoteId; href: string; workspace?: string };

const DAY_PATH_PATTERN = /^(?:\/spaces\/([0-9a-f-]{36}))?\/day\/(\d{4}-\d{2}-\d{2})\/?$/i;
const NOTE_PATH_PATTERN = /^(?:\/spaces\/([^/]+))?\/notes\/([^/]+)\/?$/;

function internalPath(value: string, origin?: string): string | null {
  if (value.startsWith("/")) {
    if (value.startsWith("//")) return null;
    try {
      const url = new URL(value, "https://internal.invalid");
      return url.search || url.hash ? null : url.pathname;
    } catch {
      return null;
    }
  }

  if (!/^https?:\/\//i.test(value) || !origin) return null;
  try {
    const url = new URL(value);
    return url.origin === origin && !url.search && !url.hash ? url.pathname : null;
  } catch {
    return null;
  }
}

export function resolveInternalNoteLink(value: string, origin?: string): InternalNoteLink | null {
  const path = internalPath(value, origin);
  if (!path) return null;

  const dayMatch = DAY_PATH_PATTERN.exec(path);
  if (dayMatch) {
    if (dayMatch[1] && !spaceIdSchema.safeParse(dayMatch[1]).success) return null;
    try {
      const date = parseDateKey(dayMatch[2]!);
      return {
        kind: "journal",
        date,
        href: dayMatch[1] ? `/spaces/${dayMatch[1]}/day/${date}` : `/day/${date}`,
        label: date,
        workspace: dayMatch[1]?.toLowerCase(),
      };
    } catch {
      return null;
    }
  }

  const noteMatch = NOTE_PATH_PATTERN.exec(path);
  if (!noteMatch) return null;
  try {
    const spaceId = noteMatch[1]?.toLowerCase();
    if (spaceId && !spaceIdSchema.safeParse(spaceId).success) return null;
    const decodedId = decodeURIComponent(noteMatch[2]!);
    const parsed = regularNoteIdSchema.safeParse(decodedId);
    return parsed.success
      ? { kind: "note", id: parsed.data, href: notePathForId(parsed.data, spaceId), workspace: spaceId }
      : null;
  } catch {
    return null;
  }
}

export function isPlainPrimaryClick(event: Pick<MouseEvent, "button" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">) {
  return event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;
}
