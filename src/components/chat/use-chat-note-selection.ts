import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { readChatNoteSelection, type ChatNoteSelection } from "@/lib/client/chat-note-selection";

// DOM-only selection tracking. Persistence and note creation stay in controllers.
export function useChatNoteSelection(frame: RefObject<HTMLDivElement | null>, paused: boolean) {
  const [selection, setSelection] = useState<ChatNoteSelection | null>(null);
  const selected = useRef<ChatNoteSelection | null>(null);
  const read = useCallback(() => (frame.current ? readChatNoteSelection(frame.current) : null), [frame]);
  useEffect(() => {
    if (paused) return;
    let raf = 0,
      dragging = false;
    const capture = () => {
      if (dragging) return;
      const next = read();
      if (!next && document.activeElement?.closest("[data-save-action]")) return;
      selected.current = next;
      setSelection(next);
    };
    const schedule = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(capture);
    };
    const down = (event: PointerEvent) => {
      if (!(event.target as Element).closest("[data-save-action]")) dragging = true;
    };
    const up = () => {
      dragging = false;
      capture();
    };
    document.addEventListener("selectionchange", schedule);
    document.addEventListener("pointerdown", down);
    document.addEventListener("pointerup", up);
    document.addEventListener("pointercancel", up);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("selectionchange", schedule);
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("pointerup", up);
      document.removeEventListener("pointercancel", up);
    };
  }, [paused, read]);
  return {
    selection,
    selected,
    read,
    capture: () => {
      selected.current = read() ?? selected.current;
    },
    clear: () => {
      selected.current = null;
      setSelection(null);
    },
  };
}
