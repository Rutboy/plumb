import type { EditorView } from "@milkdown/kit/prose/view";

type Subscriber = (element: HTMLElement | null) => void;
function floatingControlRegistry() {
  const elements = new WeakMap<EditorView, HTMLElement>();
  const subscribers = new WeakMap<EditorView, Set<Subscriber>>();

  /** Geometry notifications include asynchronous Floating UI repositioning. */
  function register(view: EditorView, element: HTMLElement) {
    elements.set(view, element);
    const notify = () => subscribers.get(view)?.forEach((listener) => listener(element));
    const mutations = new MutationObserver(notify);
    mutations.observe(element, { attributes: true, childList: true, subtree: true });
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(notify);
    resize?.observe(element);
    notify();
    return () => {
      mutations.disconnect();
      resize?.disconnect();
      elements.delete(view);
      subscribers.get(view)?.forEach((listener) => listener(null));
    };
  }

  function subscribe(view: EditorView, listener: Subscriber) {
    const listeners = subscribers.get(view) ?? new Set<Subscriber>();
    subscribers.set(view, listeners);
    listeners.add(listener);
    listener(elements.get(view) ?? null);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) subscribers.delete(view);
    };
  }

  return { register, subscribe };
}

export const { register: registerSelectionToolbar, subscribe: subscribeSelectionToolbar } = floatingControlRegistry();
export const { register: registerLinkEdit, subscribe: subscribeLinkEdit } = floatingControlRegistry();
export const { register: registerLinkPreview, subscribe: subscribeLinkPreview } = floatingControlRegistry();
