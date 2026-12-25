import { KakDelaReadOnlyMarkdown } from "@/lib/editor/kakdela-editor/read-only-markdown";
// Same stylesheet entry as the actual Journal/Notes layout; no panel type scale.

export function NotePreview({ text }: { text: string }) {
  return (
    <div data-note-preview>
      <KakDelaReadOnlyMarkdown text={text} />
    </div>
  );
}
