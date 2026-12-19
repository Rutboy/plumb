import type { EditorViewportSnapshot } from "@/components/editor-visual-viewport";

const DROPDOWN_GAP = 8;
const DROPDOWN_OFFSET = 4;
const DROPDOWN_WIDTH = 184;
const DROPDOWN_MAX_HEIGHT = 240;
// One 44px touch control plus the dropdown's 4px padding and 1px border.
const MIN_USABLE_HEIGHT = 44 + 2 * (4 + 1);

export type TopBarDropdownAnchor = Pick<DOMRect, "top" | "bottom" | "left">;

/** Keeps the portalled selector inside the current visual viewport, including with a mobile keyboard open. */
export function getTopBarDropdownPosition(
  anchor: TopBarDropdownAnchor,
  viewport: EditorViewportSnapshot,
) {
  const viewportLeft = viewport.offsetLeft;
  const viewportTop = viewport.offsetTop;
  const viewportRight = viewportLeft + viewport.width;
  const viewportBottom = viewportTop + viewport.height;
  const width = Math.max(0, Math.min(DROPDOWN_WIDTH, viewport.width - DROPDOWN_GAP * 2));
  const left = Math.max(
    viewportLeft + DROPDOWN_GAP,
    Math.min(anchor.left, viewportRight - DROPDOWN_GAP - width),
  );
  const preferredTop = Math.max(viewportTop + DROPDOWN_GAP, anchor.bottom + DROPDOWN_OFFSET);
  const roomBelow = Math.max(0, viewportBottom - DROPDOWN_GAP - preferredTop);
  const roomAbove = Math.max(0, anchor.top - DROPDOWN_OFFSET - viewportTop - DROPDOWN_GAP);

  // A long note title can leave only a clipped row below the toolbar when IME
  // is open. Use the larger space above before reducing the surface below.
  if (roomBelow < DROPDOWN_MAX_HEIGHT && roomAbove > roomBelow && roomAbove >= MIN_USABLE_HEIGHT) {
    const maxHeight = Math.min(DROPDOWN_MAX_HEIGHT, roomAbove);
    return { left, top: anchor.top - DROPDOWN_OFFSET - maxHeight, width, maxHeight };
  }

  if (roomBelow >= MIN_USABLE_HEIGHT) {
    return {
      left,
      top: preferredTop,
      width,
      maxHeight: Math.min(DROPDOWN_MAX_HEIGHT, roomBelow),
    };
  }

  const maxHeight = Math.max(
    0,
    Math.min(DROPDOWN_MAX_HEIGHT, viewport.height - DROPDOWN_GAP * 2),
  );
  return {
    left,
    top: Math.max(viewportTop + DROPDOWN_GAP, viewportBottom - DROPDOWN_GAP - maxHeight),
    width,
    maxHeight,
  };
}
