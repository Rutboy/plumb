import { MOBILE_CARET_COMFORT_INSET } from "@/components/editor-caret-visibility";

export interface EditorViewportSnapshot {
  offsetTop: number;
  offsetLeft: number;
  width: number;
  height: number;
}

type ViewportSubscriber = (snapshot: EditorViewportSnapshot, previous: EditorViewportSnapshot) => void;

interface ViewportController {
  snapshot: EditorViewportSnapshot;
  subscribers: Set<ViewportSubscriber>;
  frames: Set<(snapshot: EditorViewportSnapshot) => void>;
  animationFrame: number | null;
  pendingReads: number;
  cleanup(): void;
}

const controllers = new WeakMap<Window, ViewportController>();

/** Event-time geometry for deciding whether a gesture preceded a resize. The
 * shared controller still publishes/owns rendered viewport snapshots. */
export function readEditorViewportSnapshot(ownerWindow: Window): EditorViewportSnapshot {
  const viewport = ownerWindow.visualViewport;
  const offsetTop = viewport?.offsetTop ?? 0;
  const offsetLeft = viewport?.offsetLeft ?? 0;
  const height = viewport?.height ?? ownerWindow.innerHeight;

  return {
    offsetTop,
    offsetLeft,
    width: viewport?.width ?? ownerWindow.innerWidth,
    height,
  };
}

function sameSnapshot(left: EditorViewportSnapshot, right: EditorViewportSnapshot) {
  return (
    left.offsetTop === right.offsetTop &&
    left.offsetLeft === right.offsetLeft &&
    left.width === right.width &&
    left.height === right.height
  );
}

function createController(ownerWindow: Window): ViewportController {
  const controller: ViewportController = {
    snapshot: readEditorViewportSnapshot(ownerWindow),
    subscribers: new Set(),
    frames: new Set(),
    animationFrame: null,
    pendingReads: 0,
    cleanup() {},
  };

  const publish = () => {
    controller.animationFrame = null;
    controller.pendingReads = Math.max(0, controller.pendingReads - 1);
    const previous = controller.snapshot;
    const next = readEditorViewportSnapshot(ownerWindow);
    controller.frames.forEach((write) => write(next));
    if (!sameSnapshot(previous, next)) {
      controller.snapshot = next;
      controller.subscribers.forEach((subscriber) => subscriber(next, previous));
    }
    if (controller.pendingReads > 0) {
      controller.animationFrame = ownerWindow.requestAnimationFrame(publish);
    }
  };
  const schedule = () => {
    // Native IME panning can already have moved the layout viewport when this
    // event arrives. Keep the rendered frame aligned immediately; caret and
    // presentation consumers retain their coalesced animation-frame delivery.
    const current = readEditorViewportSnapshot(ownerWindow);
    controller.frames.forEach((write) => write(current));
    // WebKit can dispatch a VisualViewport event before its geometry has
    // settled. Reading on this frame and once on the following frame keeps the
    // final snapshot correct without timers or an event-driven render loop.
    controller.pendingReads = 2;
    if (controller.animationFrame !== null) return;
    controller.animationFrame = ownerWindow.requestAnimationFrame(publish);
  };

  const viewport = ownerWindow.visualViewport;
  viewport?.addEventListener("resize", schedule);
  viewport?.addEventListener("scroll", schedule);
  ownerWindow.addEventListener("resize", schedule);
  // WebKit can pan the window before delivering VisualViewport.scroll.
  ownerWindow.addEventListener("scroll", schedule, { passive: true });
  ownerWindow.addEventListener("orientationchange", schedule);
  controller.cleanup = () => {
    if (controller.animationFrame !== null) ownerWindow.cancelAnimationFrame(controller.animationFrame);
    viewport?.removeEventListener("resize", schedule);
    viewport?.removeEventListener("scroll", schedule);
    ownerWindow.removeEventListener("resize", schedule);
    ownerWindow.removeEventListener("scroll", schedule);
    ownerWindow.removeEventListener("orientationchange", schedule);
  };

  return controller;
}

function getController(ownerWindow: Window) {
  const existing = controllers.get(ownerWindow);
  if (existing) return existing;

  const controller = createController(ownerWindow);
  controllers.set(ownerWindow, controller);
  return controller;
}

export function getEditorViewportSnapshot(ownerWindow: Window) {
  return getController(ownerWindow).snapshot;
}

export function subscribeEditorViewport(ownerWindow: Window, subscriber: ViewportSubscriber) {
  const controller = getController(ownerWindow);
  controller.subscribers.add(subscriber);

  return () => {
    controller.subscribers.delete(subscriber);
    if (controller.subscribers.size > 0 || controller.frames.size > 0) return;
    controller.cleanup();
    controllers.delete(ownerWindow);
  };
}

interface ViewportFrameInlineStyle {
  transform: string;
  width: string;
  height: string;
}

function readInlineFrameStyle(target: HTMLElement): ViewportFrameInlineStyle {
  return {
    transform: target.style.transform,
    width: target.style.width,
    height: target.style.height,
  };
}

function updateShortViewport(target: HTMLElement, height: number, restore = true) {
  if (!restore && target.hasAttribute("data-mobile-short-viewport")) return;
  const ownerWindow = target.ownerDocument.defaultView;
  if (!ownerWindow) return;
  const measuredHeight = (selector: string, fallback: number) =>
    target.querySelector(selector)?.getBoundingClientRect().height || fallback;
  const bar = target.querySelector(".mobile-bar");
  const barHeight =
    bar && ownerWindow.getComputedStyle(bar).visibility !== "hidden" ? bar.getBoundingClientRect().height : 0;
  const selectionNode = target.ownerDocument.getSelection()?.focusNode;
  const selectionElement =
    selectionNode?.nodeType === Node.ELEMENT_NODE ? (selectionNode as Element) : selectionNode?.parentElement;
  const selected = selectionElement?.closest("p,h1,h2,h3");
  const block =
    selected && target.contains(selected) && selected.closest(".ProseMirror")
      ? selected
      : target.querySelector(".ProseMirror > p, .ProseMirror > h1, .ProseMirror > h2, .ProseMirror > h3");
  const style = block ? ownerWindow.getComputedStyle(block) : null;
  const line =
    style && Number.isFinite(parseFloat(style.lineHeight))
      ? parseFloat(style.lineHeight) + (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0)
      : 32;
  // Preserve the old two-row/160px fallback while loading, but include actual
  // title height and the now-visible app bar. Reserve two writing lines.
  const minimum =
    measuredHeight(".note-header", 44) +
    measuredHeight(".milkdown-top-bar", 44) +
    barHeight +
    Math.max(MOBILE_CARET_COMFORT_INSET, line * 2) +
    8;
  const short = height < minimum;
  if (short || restore) target.toggleAttribute("data-mobile-short-viewport", short);
}

function writeViewportFrame(target: HTMLElement, snapshot: EditorViewportSnapshot, previous?: EditorViewportSnapshot) {
  if (!previous || snapshot.offsetTop !== previous.offsetTop || snapshot.offsetLeft !== previous.offsetLeft) {
    target.style.transform = `translate3d(${snapshot.offsetLeft}px, ${snapshot.offsetTop}px, 0)`;
  }
  if (!previous || snapshot.width !== previous.width) {
    target.style.width = `${snapshot.width}px`;
  }
  if (!previous || snapshot.height !== previous.height) {
    target.style.height = `${snapshot.height}px`;
  }
  if (!previous || snapshot.height !== previous.height || snapshot.width !== previous.width)
    updateShortViewport(target, snapshot.height);
}

function restoreViewportFrame(target: HTMLElement, style: ViewportFrameInlineStyle) {
  target.style.transform = style.transform;
  target.style.width = style.width;
  target.style.height = style.height;
}

/**
 * Keeps one fixed mobile frame aligned with the visual viewport. Offset-only
 * movement is a compositor transform; viewport events never enter React and
 * never invalidate inherited styles across the editor document.
 */
export function subscribeEditorViewportFrame(ownerWindow: Window, target: HTMLElement) {
  const initialStyle = readInlineFrameStyle(target);
  const initialShortViewport = target.getAttribute("data-mobile-short-viewport");
  const controller = getController(ownerWindow);
  let rendered = readEditorViewportSnapshot(ownerWindow);
  writeViewportFrame(target, rendered);
  const write = (snapshot: EditorViewportSnapshot) => {
    writeViewportFrame(target, snapshot, rendered);
    rendered = snapshot;
  };
  controller.frames.add(write);
  // A growing title or taller block can need the fallback without resizing IME.
  // Only enable it during editing; restore on viewport resize, so collapsing
  // chrome cannot switch positioning in the middle of its animation.
  const ensureWritingSpace = () => updateShortViewport(target, rendered.height, false);
  for (const name of ["focusin", "beforeinput", "input"])
    target.addEventListener(name, ensureWritingSpace, { passive: true });

  return () => {
    controller.frames.delete(write);
    if (!controller.frames.size && !controller.subscribers.size) {
      controller.cleanup();
      controllers.delete(ownerWindow);
    }
    for (const name of ["focusin", "beforeinput", "input"]) target.removeEventListener(name, ensureWritingSpace);
    restoreViewportFrame(target, initialStyle);
    if (initialShortViewport === null) target.removeAttribute("data-mobile-short-viewport");
    else target.setAttribute("data-mobile-short-viewport", initialShortViewport);
  };
}
