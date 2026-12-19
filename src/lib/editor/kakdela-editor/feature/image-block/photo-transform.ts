export type PhotoRect = { x: number; y: number; width: number; height: number };
type Size = { width: number; height: number };
export type PhotoTransform = "left" | "right" | "horizontal" | "vertical";

/** Visible bounds of the image; the editor only permits quarter turns and reflections. */
export function photoCropBounds(matrix: number[], source: Size, viewport: Size): PhotoRect {
  const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = matrix;
  const width = Math.abs(a) * source.width + Math.abs(c) * source.height;
  const height = Math.abs(b) * source.width + Math.abs(d) * source.height;
  const left = source.width / 2 + e - width / 2;
  const top = source.height / 2 + f - height / 2;
  const x = Math.max(0, left);
  const y = Math.max(0, top);
  return {
    x,
    y,
    width: Math.max(0, Math.min(viewport.width, left + width) - x),
    height: Math.max(0, Math.min(viewport.height, top + height) - y),
  };
}

export function photoRectInside(rect: PhotoRect, bounds: PhotoRect) {
  const epsilon = 0.00001;
  return (
    [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) &&
    rect.width > 0 &&
    rect.height > 0 &&
    rect.x >= bounds.x - epsilon &&
    rect.y >= bounds.y - epsilon &&
    rect.x + rect.width <= bounds.x + bounds.width + epsilon &&
    rect.y + rect.height <= bounds.y + bounds.height + epsilon
  );
}

/** Keep the crop centre and area where possible while fitting an aspect preset to the image. */
export function fitPhotoRect(rect: PhotoRect, bounds: PhotoRect, aspectRatio = NaN): PhotoRect {
  let { width, height } = rect;
  if (Number.isFinite(aspectRatio) && aspectRatio > 0) {
    width = Math.sqrt(rect.width * rect.height * aspectRatio);
    height = width / aspectRatio;
  }
  const fit = Math.min(1, bounds.width / width, bounds.height / height);
  width *= fit;
  height *= fit;
  return {
    x: Math.max(bounds.x, Math.min(bounds.x + bounds.width - width, rect.x + (rect.width - width) / 2)),
    y: Math.max(bounds.y, Math.min(bounds.y + bounds.height - height, rect.y + (rect.height - height) / 2)),
    width,
    height,
  };
}

/** Apply toolbar operations in screen coordinates, including after an earlier flip. */
export function transformPhoto(
  matrix: number[],
  source: Size,
  rect: PhotoRect,
  viewport: Size,
  action: PhotoTransform,
) {
  const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = matrix;
  const rotation = action === "left" || action === "right";
  const [ra, rb, rc, rd] =
    action === "right"
      ? [0, 1, -1, 0]
      : action === "left"
        ? [0, -1, 1, 0]
        : action === "horizontal"
          ? [-1, 0, 0, 1]
          : [1, 0, 0, -1];
  const centerX = rect.x + rect.width / 2;
  const centerY = rect.y + rect.height / 2;
  const imageX = source.width / 2 + e - centerX;
  const imageY = source.height / 2 + f - centerY;
  const width = rotation ? rect.height : rect.width;
  const height = rotation ? rect.width : rect.height;
  const fit = Math.min(1, viewport.width / width, viewport.height / height);
  const nextX = Math.max((width * fit) / 2, Math.min(viewport.width - (width * fit) / 2, centerX));
  const nextY = Math.max((height * fit) / 2, Math.min(viewport.height - (height * fit) / 2, centerY));
  return {
    matrix: [
      (ra! * a + rc! * b) * fit,
      (rb! * a + rd! * b) * fit,
      (ra! * c + rc! * d) * fit,
      (rb! * c + rd! * d) * fit,
      nextX + (ra! * imageX + rc! * imageY) * fit - source.width / 2,
      nextY + (rb! * imageX + rd! * imageY) * fit - source.height / 2,
    ],
    rect: { x: nextX - (width * fit) / 2, y: nextY - (height * fit) / 2, width: width * fit, height: height * fit },
  };
}

/** Reflow the preview without changing which source pixels the frame contains. */
export function resizePhotoViewport(matrix: number[], source: Size, rect: PhotoRect, previous: Size, next: Size) {
  const scale = Math.min(1, next.width / rect.width, next.height / rect.height);
  const oldX = rect.x + rect.width / 2;
  const oldY = rect.y + rect.height / 2;
  const width = rect.width * scale;
  const height = rect.height * scale;
  const x = Math.max(width / 2, Math.min(next.width - width / 2, oldX + (next.width - previous.width) / 2));
  const y = Math.max(height / 2, Math.min(next.height - height / 2, oldY + (next.height - previous.height) / 2));
  return {
    matrix: [
      matrix[0]! * scale,
      matrix[1]! * scale,
      matrix[2]! * scale,
      matrix[3]! * scale,
      x + (source.width / 2 + matrix[4]! - oldX) * scale - source.width / 2,
      y + (source.height / 2 + matrix[5]! - oldY) * scale - source.height / 2,
    ],
    rect: { x: x - width / 2, y: y - height / 2, width, height },
  };
}
