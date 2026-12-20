import { Plugin, TextSelection } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";

import { calculateCaretScrollAdjustment, MOBILE_CARET_COMFORT_INSET } from "@/components/editor-caret-visibility";
import { getEditorViewportSnapshot, subscribeEditorViewport } from "@/components/editor-visual-viewport";
import { findHashtags } from "@/lib/hashtags";
import { traceCaret } from "./caret-diagnostics";
import { externalMarkdownPatchMeta } from "./transaction-meta";

/** Product-semantic decoration. It never changes the Markdown document. */
export const hashtagDecorationPlugin = $prose(
  () =>
    new Plugin({
      props: {
        decorations(state) {
          const decorations: Decoration[] = [];
          state.doc.descendants((node, position, parent) => {
            if (!node.isText || !node.text || parent?.type.spec.code) return;
            if (
              node.marks.some(
                (mark) => mark.type.name === "code_inline" || mark.type.name === "code" || mark.type.name === "link",
              )
            )
              return;

            for (const hashtag of findHashtags(node.text)) {
              decorations.push(
                Decoration.inline(position + hashtag.from, position + hashtag.to, { class: "journal-hashtag" }),
              );
            }
          });

          return decorations.length > 0 ? DecorationSet.create(state.doc, decorations) : null;
        },
      },
    }),
);

const ignoreTouchFocus = () => false;

/** Owns first-touch selection/focus; viewport and scrolling remain in their
 * existing controller and caret plugin. */
export function createMobileFocusPlugin() {
  return $prose(() => {
    let touchFocusCandidate = false;
    let prepareTouchFocus: (event: MouseEvent) => boolean = ignoreTouchFocus;
    return new Plugin({
      props: {
        handleDOMEvents: {
          pointerdown(_view, event) {
            touchFocusCandidate = event.pointerType === "touch";
            return false;
          },
          pointercancel() {
            touchFocusCandidate = false;
            return false;
          },
          contextmenu() {
            touchFocusCandidate = false;
            return false;
          },
          mousedown(_view, event) {
            if (touchFocusCandidate) {
              touchFocusCandidate = false;
              return prepareTouchFocus(event);
            }
            return false;
          },
          touchmove() {
            touchFocusCandidate = false;
            return false;
          },
        },
      },
      view(view) {
        const ownerWindow = view.dom.ownerDocument.defaultView;
        let destroyed = false;
        let focusFrame: number | null = null;
        let restoreFocusStyle: (() => void) | null = null;
        const restoreFocusGeometry = () => {
          if (focusFrame !== null && ownerWindow) ownerWindow.cancelAnimationFrame(focusFrame);
          focusFrame = null;
          restoreFocusStyle?.();
          restoreFocusStyle = null;
        };
        prepareTouchFocus = (event) => {
          // WebKit's first native contenteditable focus pans the *window*, even
          // with preventScroll, before the fixed frame/inner scroller can resize.
          // Native video shows that chasing that pan with transforms cannot keep
          // the painted chrome stationary. Limit this handoff to a first touch
          // focus in the mobile frame; mouse, zoom, composition and selection
          // gestures retain their native paths.
          if (
            !ownerWindow?.CSS?.supports("-webkit-touch-callout", "none") ||
            !view.editable ||
            view.hasFocus() ||
            view.composing ||
            !view.dom.closest("[data-mobile-viewport-frame]") ||
            (ownerWindow.visualViewport?.scale ?? 1) !== 1 ||
            event.button !== 0 ||
            event.shiftKey ||
            event.metaKey ||
            event.ctrlKey ||
            event.altKey
          )
            return false;
          const target = event.target instanceof Element ? event.target : null;
          if (target?.closest('input,textarea,button,select,[contenteditable="false"]')) return false;
          const native = view.dom.ownerDocument.getSelection();
          if (native && !native.isCollapsed && native.focusNode && view.dom.contains(native.focusNode)) return false;
          const hit = view.posAtCoords({ left: event.clientX, top: event.clientY });
          if (!hit || !view.state.doc.resolve(hit.pos).parent.isTextblock) return false;
          traceCaret(view, "mobile-focus-position", {
            hitPosition: hit.pos,
            hitBlockLength: view.state.doc.resolve(hit.pos).parent.content.size,
            targetLength: target?.closest("p,h1,h2,h3,pre")?.textContent?.length,
            x: event.clientX,
            y: event.clientY,
          });
          // This completed touch already has an exact model position. Native
          // compatibility mouse selection would hit-test again while the focus
          // geometry is temporary (WebKit can select the next list item).
          // Touch/pan/long-press events themselves are never cancelled.
          event.preventDefault();
          const selection = TextSelection.create(view.state.doc, hit.pos);
          if (!selection.eq(view.state.selection))
            view.dispatch(view.state.tr.setSelection(selection).setMeta("pointer", true));
          // A collapsed DOM caret survives blur in Safari. On the next focus
          // WebKit reveals that old caret against the temporary geometry,
          // scrolling the inner container before our minimal reveal can run.
          // Discard only that inactive caret; view.focus() immediately installs
          // the authoritative EditorState selection. Never clear a user range.
          if (native?.focusNode && view.dom.contains(native.focusNode)) native.removeAllRanges();
          restoreFocusGeometry();
          const style = view.dom.style;
          const original = style.getPropertyValue("transform"),
            priority = style.getPropertyPriority("transform");
          const distance =
            Math.max(0, view.dom.getBoundingClientRect().bottom) +
            Math.max(ownerWindow.innerHeight, ownerWindow.visualViewport?.height ?? 0);
          const temporary = `translateY(-${distance}px)${original && original !== "none" ? ` ${original}` : ""}`;
          style.setProperty("transform", temporary, "important");
          const applied = style.getPropertyValue("transform");
          restoreFocusStyle = () => {
            if (style.getPropertyValue("transform") === applied) {
              if (original) style.setProperty("transform", original, priority);
              else style.removeProperty("transform");
            }
          };
          // Focus sees an editable above the viewport, so WebKit does not plan
          // an ancestor pan. Restore before the next paint: neither text nor
          // chrome is hidden in rendered frames. Selection stays in EditorState
          // and the existing caret controller owns subsequent IME occlusion.
          try {
            view.focus();
          } finally {
            if (!destroyed)
              focusFrame = ownerWindow.requestAnimationFrame(() => {
                focusFrame = null;
                restoreFocusGeometry();
                traceCaret(view, "mobile-focus-restored", {
                  blockLength: view.state.selection.$head.parent.content.size,
                });
                view.dispatch(view.state.tr.scrollIntoView());
              });
          }
          // Selection and focus are already committed. ProseMirror must not
          // hit-test a second time while the temporary geometry is applied.
          return true;
        };
        return {
          destroy() {
            destroyed = true;
            restoreFocusGeometry();
            // A closure created here shares the view's lexical context even if
            // its body never reads it. The retained plugin must release that
            // context when the editor is destroyed.
            prepareTouchFocus = ignoreTouchFocus;
            touchFocusCandidate = false;
          },
        };
      },
    });
  });
}

const ignoreCaretAction = () => {};

/** Keeps the caret above the software keyboard without coupling editor UI to routes. */
export function createCaretVisibilityPlugin() {
  return $prose(() => {
    let requestCheck: (reason: string, resume?: boolean) => void = ignoreCaretAction;
    let cancelWritingIntent = ignoreCaretAction;
    let diagnosticView: EditorView | undefined;
    return new Plugin({
      filterTransaction(transaction) {
        if (transaction.getMeta(externalMarkdownPatchMeta)) cancelWritingIntent();
        if (diagnosticView)
          traceCaret(diagnosticView, "transaction", {
            docChanged: transaction.docChanged,
            selectionSet: transaction.selectionSet,
            scrollIntoView: transaction.scrolledIntoView,
            nextPosition: transaction.selection.head,
            nextEmpty: transaction.selection.$head.parent.content.size === 0,
            nextBlockLength: transaction.selection.$head.parent.content.size,
          });
        return true;
      },
      props: {
        handleScrollToSelection(view) {
          traceCaret(view, "handleScrollToSelection");
          if (
            !(view.state.selection instanceof TextSelection) ||
            !view.state.selection.empty ||
            !view.dom.closest("[data-editor-scroll-container]")
          )
            return false;
          // ProseMirror otherwise walks every ancestor (including the overflow-hidden
          // fixed frame) synchronously, before its visualViewport transform settles.
          // Let the browser scroll natively; one deferred check owns our correction.
          requestCheck("prosemirror");
          return true;
        },
        handleDOMEvents: {
          beforeinput() {
            requestCheck("beforeinput", true);
            return false;
          },
          input() {
            requestCheck("input", true);
            return false;
          },
          paste() {
            // ProseMirror prevents native paste and may emit no input event.
            requestCheck("paste", true);
            return false;
          },
          keydown(_view, event) {
            // Structural commands and keyboard navigation can be handled before
            // the browser emits input. Modifier-only keys do not reclaim scroll.
            const historyKey = (event.ctrlKey || event.metaKey) && ["z", "y"].includes(event.key.toLowerCase());
            if (
              historyKey ||
              [
                "Enter",
                "Backspace",
                "Delete",
                "ArrowUp",
                "ArrowDown",
                "ArrowLeft",
                "ArrowRight",
                "Home",
                "End",
                "PageUp",
                "PageDown",
              ].includes(event.key)
            ) {
              requestCheck(
                ["Enter", "Backspace", "Delete"].includes(event.key) || historyKey ? "keyboard" : "navigation",
                true,
              );
            }
            return false;
          },
          compositionend() {
            requestCheck("compositionend", true);
            return false;
          },
        },
      },
      view(view) {
        diagnosticView = view;
        let animationFrame: number | null = null;
        const ownerWindow = view.dom.ownerDocument.defaultView;
        const scrollContainer = view.dom.closest<HTMLElement>("[data-editor-scroll-container]");

        let manualScroll = false;
        let pointerTap = false;
        let writingIntent: { state: EditorView["state"]; applied: boolean; navigation: boolean } | null = null;
        let compositionChanged = false;
        let awaitingNativeSelection = false;
        const focused = () =>
          view.hasFocus() && view.state.selection instanceof TextSelection && view.state.selection.empty;
        const schedule = (reason: string, resume = false) => {
          if (resume) {
            manualScroll = false;
            // input/beforeinput can follow a structural key's transaction, or
            // precede WebKit's DOMObserver commit. Retain the action's original
            // state until its actual document/selection update has arrived.
            if (!writingIntent || !["beforeinput", "input", "compositionend"].includes(reason)) {
              writingIntent = {
                state: view.state,
                applied: reason === "compositionend" && compositionChanged,
                navigation: reason === "navigation",
              };
            }
            if (reason === "compositionend") compositionChanged = false;
          }
          traceCaret(view, "schedule", { trigger: reason, manualScroll, pending: animationFrame !== null });
          if (!ownerWindow || !scrollContainer || !focused() || manualScroll) return;
          if (animationFrame !== null) return;
          animationFrame = ownerWindow.requestAnimationFrame(() => {
            animationFrame = null;
            if (!focused() || view.composing || manualScroll) {
              return;
            }

            // WebKit can resize/pan for the newly tapped DOM selection before
            // ProseMirror's DOMObserver commits it. Revealing state.selection
            // in that interval scrolls back to the previous block (possibly
            // the start of a long document). Keep native reveal in charge until
            // the editor has consumed that selection; never rewrite it here.
            const native = view.dom.ownerDocument.getSelection();
            if (native?.focusNode && view.dom.contains(native.focusNode)) {
              const nativePosition = native.isCollapsed ? view.posAtDOM(native.focusNode, native.focusOffset) : null;
              if (nativePosition !== view.state.selection.head) {
                awaitingNativeSelection = true;
                traceCaret(view, "await-native-selection", { nativePosition });
                return;
              }
            }
            awaitingNativeSelection = false;

            // Safari may commit Enter's structural transaction in a later
            // task, without input. A RAF on the old state must neither consume
            // writing intent nor correct the old caret. No delay is needed.
            const comfort = Boolean(
              writingIntent &&
                (writingIntent.applied ||
                  writingIntent.state.doc !== view.state.doc ||
                  (writingIntent.navigation && !writingIntent.state.selection.eq(view.state.selection))),
            );
            // Navigation at a document boundary can legitimately leave the
            // selection unchanged. It still requests minimal caret visibility.
            if (writingIntent && !comfort && !writingIntent.navigation) return;
            if (comfort) writingIntent = null;

            const viewport = getEditorViewportSnapshot(ownerWindow);
            const caret = view.coordsAtPos(view.state.selection.head);
            const scrollBounds = scrollContainer.getBoundingClientRect();
            // The mobile frame already follows visualViewport. Measure its DOM
            // bounds in the same coordinate space as coordsAtPos/scrollBounds.
            // iOS Safari can report a nonzero offsetTop while the frame's rect
            // starts at zero after native caret panning; mixing those spaces
            // falsely hides a visible upper line and scrolls it down on input.
            const frame = scrollContainer.closest<HTMLElement>("[data-mobile-viewport-frame]");
            const frameBounds = frame?.getBoundingClientRect();
            const appBar = frame?.querySelector<HTMLElement>(".mobile-bar");
            // In a short landscape frame the note header/TopBar scroll in flow.
            // A visible app bar still occludes the top of the writing surface.
            const appBarBottom =
              appBar && ownerWindow.getComputedStyle(appBar).visibility !== "hidden"
                ? appBar.getBoundingClientRect().bottom
                : scrollBounds.top;
            const topBarBottom =
              view.dom
                .closest<HTMLElement>(".milkdown")
                ?.querySelector<HTMLElement>(".milkdown-top-bar")
                ?.getBoundingClientRect().bottom ?? scrollBounds.top;
            const occlusionTop = Math.max(
              frameBounds?.top ?? viewport.offsetTop,
              scrollBounds.top,
              topBarBottom,
              appBarBottom,
            );
            const viewportBottom = Math.min(
              frameBounds?.bottom ?? viewport.offsetTop + viewport.height,
              scrollBounds.bottom,
            );
            // Before sticky chrome reaches its pinned position, an ad/title
            // can place the toolbar below the keyboard edge. A zero-height
            // range would suppress the very scroll that brings it into view.
            // Reveal one caret line first; normal geometry then owns comfort.
            const viewportTop = Math.min(
              occlusionTop,
              Math.max(
                frameBounds?.top ?? viewport.offsetTop,
                scrollBounds.top,
                viewportBottom - (caret.bottom - caret.top),
              ),
            );
            const adjustment = calculateCaretScrollAdjustment({
              caretTop: caret.top,
              caretBottom: caret.bottom,
              viewportTop,
              viewportHeight: Math.max(0, viewportBottom - viewportTop),
              mode: "mobile",
              // IME/formatting only reveal actual occlusion. Reserving writing
              // comfort here moves an already visible line and can request a
              // second correction as the viewport finishes resizing.
              bottomComfortInset: comfort ? MOBILE_CARET_COMFORT_INSET : 0,
            });

            traceCaret(view, "check", {
              caretTop: caret.top,
              caretBottom: caret.bottom,
              viewportTop,
              viewportBottom,
              adjustment,
              comfort,
              scrollTop: scrollContainer.scrollTop,
            });

            // Visible is the normal case: no corrective frame and no scroll.
            if (Math.abs(adjustment) < 1) {
              return;
            }
            traceCaret(view, "correction", { adjustment });
            scrollContainer.scrollBy({ top: adjustment, behavior: "auto" });
          });
        };
        requestCheck = schedule;
        const yieldToGesture = () => {
          pointerTap = false;
          manualScroll = true;
          writingIntent = null;
          awaitingNativeSelection = false;
          if (animationFrame !== null && ownerWindow) ownerWindow.cancelAnimationFrame(animationFrame);
          animationFrame = null;
        };
        scrollContainer?.addEventListener("touchmove", yieldToGesture, { passive: true });
        scrollContainer?.addEventListener("wheel", yieldToGesture, { passive: true });
        cancelWritingIntent = () => {
          writingIntent = null;
          awaitingNativeSelection = false;
          compositionChanged = false;
          if (animationFrame !== null && ownerWindow) ownerWindow.cancelAnimationFrame(animationFrame);
          animationFrame = null;
        };
        const beginPointer = () => {
          pointerTap = true;
        };
        const finishPointer = () => {
          if (!pointerTap) return;
          // Native selection may still point at the old paragraph on pointerup.
          // The browser owns taps; keyboard occlusion/input request a later check.
          pointerTap = false;
          manualScroll = false;
        };
        const cancelPointer = () => {
          pointerTap = false;
        };
        scrollContainer?.addEventListener("pointerdown", cancelWritingIntent, { passive: true });
        view.dom.addEventListener("blur", cancelWritingIntent);
        view.dom.addEventListener("pointerdown", beginPointer, { passive: true });
        view.dom.addEventListener("pointerup", finishPointer, { passive: true });
        view.dom.addEventListener("pointercancel", cancelPointer, { passive: true });

        // The shared controller also tracks visualViewport.scroll for the mobile frame.
        // The browser owns offset-only contenteditable caret scrolling, so reacting to
        // those updates with scrollBy would recreate the WebKit feedback loop.
        const unsubscribeViewport = ownerWindow
          ? subscribeEditorViewport(ownerWindow, (current, previous) => {
              // Expansion (keyboard dismissal) needs no caret correction either.
              if (current.height < previous.height || current.width !== previous.width) schedule("viewport-resize");
            })
          : () => {};

        return {
          update(_view, previousState) {
            if (view.composing && view.state.doc !== previousState.doc) compositionChanged = true;
            traceCaret(view, "update", {
              docChanged: view.state.doc !== previousState.doc,
              selectionChanged: !view.state.selection.eq(previousState.selection),
            });
            if (
              writingIntent &&
              (writingIntent.state.doc !== view.state.doc ||
                (writingIntent.navigation && !writingIntent.state.selection.eq(view.state.selection)))
            ) {
              writingIntent.applied = true;
              schedule("writing-applied");
            }
            if (awaitingNativeSelection && !view.state.selection.eq(previousState.selection)) {
              schedule("native-selection-applied");
            }
            // State updates (including remote patches, decoration/selection
            // repair and autosave) do not claim scroll ownership. User input,
            // explicit ProseMirror reveal and viewport occlusion request checks.
          },
          destroy() {
            diagnosticView = undefined;
            if (animationFrame !== null && ownerWindow) {
              ownerWindow.cancelAnimationFrame(animationFrame);
            }
            unsubscribeViewport();
            scrollContainer?.removeEventListener("touchmove", yieldToGesture);
            scrollContainer?.removeEventListener("wheel", yieldToGesture);
            scrollContainer?.removeEventListener("pointerdown", cancelWritingIntent);
            view.dom.removeEventListener("blur", cancelWritingIntent);
            view.dom.removeEventListener("pointerdown", beginPointer);
            view.dom.removeEventListener("pointerup", finishPointer);
            view.dom.removeEventListener("pointercancel", cancelPointer);
            // Remove listeners with their original identity before releasing
            // the view-scoped callbacks retained by the plugin factory.
            requestCheck = ignoreCaretAction;
            cancelWritingIntent = ignoreCaretAction;
          },
        };
      },
    });
  });
}
