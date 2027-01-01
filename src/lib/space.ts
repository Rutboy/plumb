import { z } from "zod";
import { SpaceWriteForbiddenError } from "@/lib/space-errors";

export const DEFAULT_SPACE_NAME = "Личное";
export const spaceIdSchema = z.uuid();
export type SpaceId = string & { readonly __spaceId: unique symbol };

export const spaceNameSchema = z
  .string()
  .trim()
  .min(1, "Введите название пространства")
  .max(100, "Название пространства не должно быть длиннее 100 символов");

export function parseSpaceId(value: string): SpaceId {
  return spaceIdSchema.parse(value) as SpaceId;
}

export function spaceNameKey(value: string): string {
  return normalizedSpaceName(spaceNameSchema.parse(value));
}

// Older native libraries can contain names outside the current input limits.
export function normalizedSpaceName(value: string) {
  return value.trim().normalize("NFKC").toLocaleLowerCase("ru-RU");
}

export function spaceNameTaken(spaces: readonly SpaceSummary[], name: string, except?: string) {
  const parsed = spaceNameSchema.safeParse(name);
  if (!parsed.success) return false;
  const key = normalizedSpaceName(parsed.data);
  return spaces.some((space) => space.id !== except && normalizedSpaceName(space.name) === key);
}

export interface SpaceSummary {
  id: SpaceId;
  name: string;
  role: SpaceRole;
  /** The workspace selected for ordinary startup. */
  isDefault: boolean;
  /** The original personal workspace, protected independently of preference. */
  isSystem?: boolean;
  /** Missing only in older cached account DTOs; fresh server summaries include it. */
  memberCount?: number;
}

export type SpaceRole = "OWNER" | "EDITOR" | "VIEWER";

export function canWriteSpaceContent(role: SpaceRole): boolean {
  return role === "OWNER" || role === "EDITOR";
}

export function assertSpaceContentWrite(space: Pick<SpaceSummary, "role">): void {
  if (!canWriteSpaceContent(space.role)) throw new SpaceWriteForbiddenError();
}

export interface JournalSpace {
  id: SpaceId;
  /** Historical journal storage layout, independent of the startup workspace. */
  isStorageRoot: boolean;
}

export function journalSpace(id: string, systemSpaceId: string): JournalSpace {
  const parsedId = parseSpaceId(id);
  return { id: parsedId, isStorageRoot: parsedId === parseSpaceId(systemSpaceId) };
}
