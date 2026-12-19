import { TextSelection } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";

export function selectEditorText(view: EditorView, text: string, offset = 0, length = 0) {
  let from: number | undefined;
  view.state.doc.descendants((node, pos) => {
    if (node.isTextblock && node.textContent === text) from = pos + 1 + offset;
  });
  if (from === undefined) throw new Error(`Missing text block: ${text}`);
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, from + length)));
  view.focus();
}

export function pressEditorKey(target: HTMLElement, mac: boolean, key: string, transform = false) {
  const digit = /^[1-6]$/.test(key);
  const code = digit ? `Digit${key}` : key === "h" ? "KeyH" : key;
  const keyCode = digit ? key.charCodeAt(0) : key === "h" ? 72 : key === "Enter" ? 13 : key === "ArrowUp" ? 38 : 40;
  const event = new KeyboardEvent("keydown", {
    key: digit
      ? mac
        ? ["¡", "™", "£", "¢", "∞", "§"][Number(key) - 1]
        : "!@#$%^"[Number(key) - 1]
      : key === "h"
        ? "H"
        : key,
    code,
    keyCode,
    ctrlKey: !mac,
    metaKey: mac,
    shiftKey: transform ? !mac : key !== "Enter",
    altKey: transform && mac,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
}
