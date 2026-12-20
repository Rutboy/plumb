import { editorText } from "@/i18n";
/** Presentation fallback only; an empty title stays empty in note metadata. */
export function regularNoteDisplayTitle(title: string): string {
  return title.trim() || editorText("Без названия");
}
