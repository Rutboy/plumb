import type { EditorView } from "@milkdown/kit/prose/view";

type BottomOverlay = { height: number; exclusive: boolean };
type Subscriber = (overlay: BottomOverlay) => void;
const subscribers = new WeakMap<EditorView, Set<Subscriber>>();
const overlays = new WeakMap<EditorView, BottomOverlay>();

/** Editor-owned coordination between the AI surface and contextual toolbar. */
export function setEditorBottomOverlay(view: EditorView, overlay: BottomOverlay) {
  const previous = overlays.get(view);
  if (previous?.height === overlay.height && previous.exclusive === overlay.exclusive) return;
  overlays.set(view, overlay);
  subscribers.get(view)?.forEach((subscriber) => subscriber(overlay));
}

export function subscribeEditorBottomOverlay(view: EditorView, subscriber: Subscriber) {
  const listeners = subscribers.get(view) ?? new Set<Subscriber>();
  subscribers.set(view, listeners);
  listeners.add(subscriber);
  subscriber(overlays.get(view) ?? { height: 0, exclusive: false });
  return () => {
    listeners.delete(subscriber);
    if (!listeners.size) subscribers.delete(view);
  };
}
