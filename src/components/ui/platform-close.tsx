"use client";

import * as React from "react";

type Watcher = EventTarget & { destroy(): void };
type EscapeHandler = ((event: KeyboardEvent) => void) | undefined;
type OpenState = { open: boolean; onOpenChange(open: boolean): void };
const EscapeContext = React.createContext<React.RefObject<EscapeHandler> | null>(null);
type CloseLayer = { readonly parent: CloseLayer | null; cancel(event: KeyboardEvent): void; close(): void };
const CloseLayerContext = React.createContext<CloseLayer | null>(null);
const managers = new WeakMap<Window, { add(layer: CloseLayer): () => void }>();

function closeManager(owner: Window, Constructor: new () => Watcher) {
  const existing = managers.get(owner);
  if (existing) return existing;
  const layers: CloseLayer[] = [];
  let watcher: Watcher | null = null;
  const top = () =>
    layers.findLast(
      (layer) =>
        !layers.some((other) => {
          for (let parent = other.parent; parent; parent = parent.parent) if (parent === layer) return true;
          return false;
        }),
    );
  const ensureWatcher = () => {
    if (watcher || !layers.length) return;
    const current = (watcher = new Constructor());
    current.addEventListener("cancel", (event) => {
      const request = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
      top()?.cancel(request);
      if (request.defaultPrevented) event.preventDefault();
    });
    current.addEventListener("close", () => {
      if (watcher !== current) return;
      watcher = null;
      current.destroy();
      top()?.close();
      // One native watcher prevents same-gesture grouping from closing both a
      // child modal and its parent. Re-arm for the next platform close request.
      queueMicrotask(ensureWatcher);
    });
  };
  const manager = {
    add(layer: CloseLayer) {
      layers.push(layer);
      ensureWatcher();
      return () => {
        const index = layers.indexOf(layer);
        if (index !== -1) layers.splice(index, 1);
        if (!layers.length) {
          watcher?.destroy();
          watcher = null;
        }
      };
    },
  };
  managers.set(owner, manager);
  return manager;
}

/** Connect Radix open state to Android Back without adding router history entries. */
export function PlatformCloseProvider({
  open,
  defaultOpen = false,
  onOpenChange,
  children,
}: {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?(open: boolean): void;
  children(state: OpenState): React.ReactNode;
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen);
  const visible = open ?? uncontrolledOpen;
  const escape = React.useRef<EscapeHandler>(undefined);
  const change = React.useCallback(
    (next: boolean) => {
      if (open === undefined) setUncontrolledOpen(next);
      onOpenChange?.(next);
    },
    [open, onOpenChange],
  );
  const close = React.useEffectEvent(() => change(false));
  const parent = React.useContext(CloseLayerContext);
  const [layer] = React.useState<CloseLayer>(() => ({
    parent,
    cancel: (event) => escape.current?.(event),
    close: () => close(),
  }));

  React.useEffect(() => {
    const Constructor = (window as Window & { CloseWatcher?: new () => Watcher }).CloseWatcher;
    if (!visible || !Constructor) return;
    return closeManager(window, Constructor).add(layer);
  }, [visible, layer]);

  return (
    <CloseLayerContext.Provider value={layer}>
      <EscapeContext.Provider value={escape}>
        {children({ open: visible, onOpenChange: change })}
      </EscapeContext.Provider>
    </CloseLayerContext.Provider>
  );
}

export function usePlatformCloseEscape(handler: EscapeHandler) {
  const escapeRef = React.useContext(EscapeContext);
  React.useEffect(() => {
    if (!escapeRef) return;
    escapeRef.current = handler;
    return () => {
      escapeRef.current = undefined;
    };
  }, [escapeRef, handler]);
}
