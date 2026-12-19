export type CaretViewportMode = "desktop" | "mobile";

export const MOBILE_CARET_COMFORT_INSET = 64;

export interface CaretViewportGeometry {
  caretTop: number;
  caretBottom: number;
  viewportTop: number;
  viewportHeight: number;
  mode: CaretViewportMode;
  bottomComfortInset?: number;
}

export function calculateCaretScrollAdjustment(geometry: CaretViewportGeometry): number {
  const inset = geometry.bottomComfortInset ?? MOBILE_CARET_COMFORT_INSET;
  if (
    geometry.mode === "desktop" ||
    ![geometry.caretTop, geometry.caretBottom, geometry.viewportTop, geometry.viewportHeight, inset].every(
      Number.isFinite,
    ) ||
    geometry.viewportHeight <= 0 ||
    geometry.caretBottom <= geometry.caretTop ||
    inset < 0
  )
    return 0;

  const viewportBottom = geometry.viewportTop + geometry.viewportHeight;
  // Keep context above the writing line, without centering it. On a very short
  // viewport reserve at most a quarter of the available height.
  const safeBottom = viewportBottom - Math.min(inset, geometry.viewportHeight / 4);
  if (geometry.caretTop < geometry.viewportTop) {
    return geometry.caretTop - geometry.viewportTop;
  }
  if (geometry.caretBottom > safeBottom) {
    return Math.min(geometry.caretBottom - safeBottom, geometry.caretTop - geometry.viewportTop);
  }

  return 0;
}
