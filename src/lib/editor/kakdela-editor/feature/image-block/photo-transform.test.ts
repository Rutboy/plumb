import { expect, it } from "vitest";
import { transformPhoto, resizePhotoViewport, photoCropBounds, photoRectInside, fitPhotoRect } from "./photo-transform";

const source = { width: 640, height: 360 };
const viewport = { width: 800, height: 800 };
const rect = { x: 80, y: 220, width: 640, height: 360 };
const matrix = [1, 0, 0, 1, 80, 220];

it("limits the crop to the actual image, including letterboxing, zoom and quarter turns", () => {
  expect(photoCropBounds(matrix, source, viewport)).toEqual(rect);
  expect(photoRectInside({ x: 0, y: 0, width: 100, height: 100 }, rect)).toBe(false);
  expect(photoRectInside({ x: 100, y: 240, width: 100, height: 100 }, rect)).toBe(true);
  const rotated = transformPhoto(matrix, source, rect, viewport, "right");
  expect(photoCropBounds(rotated.matrix, source, viewport)).toEqual(rotated.rect);
  for (const action of ["horizontal", "vertical"] as const) {
    const flipped = transformPhoto(rotated.matrix, source, rotated.rect, viewport, action);
    expect(photoRectInside(flipped.rect, photoCropBounds(flipped.matrix, source, viewport))).toBe(true);
  }
  expect(photoCropBounds([2, 0, 0, 2, 80, 220], source, viewport)).toEqual({ x: 0, y: 40, width: 800, height: 720 });
});

it("fits every aspect preset inside a non-centred image without losing the crop centre unnecessarily", () => {
  const bounds = { x: 80.125, y: 220.25, width: 640.5, height: 360.5 };
  const crop = { x: 250, y: 300, width: 160, height: 120 };
  for (const ratio of [NaN, 640 / 360, 1, 4 / 3, 3 / 4, 16 / 9]) {
    const next = fitPhotoRect(crop, bounds, ratio);
    expect(photoRectInside(next, bounds)).toBe(true);
    expect(next.x + next.width / 2).toBeCloseTo(330);
    expect(next.y + next.height / 2).toBeCloseTo(360);
    if (Number.isFinite(ratio)) expect(next.width / next.height).toBeCloseTo(ratio);
    const expanded = fitPhotoRect({ x: -100, y: -100, width: 1500, height: 2000 }, bounds, ratio);
    expect(photoRectInside(expanded, bounds)).toBe(true);
    if (Number.isFinite(ratio)) expect(expanded.width / expanded.height).toBeCloseTo(ratio);
  }
  expect(photoRectInside({ x: NaN, y: 0, width: 2, height: 2 }, bounds)).toBe(false);
  expect(photoRectInside({ x: 80, y: 220, width: 0, height: 0 }, bounds)).toBe(false);
});

it.each([
  ["horizontal", [656, 260], [260, 144]],
  ["vertical", [144, 540], [540, 656]],
] as const)(
  "mirrors a source point in the %s screen direction, before and after rotation",
  (action, expected, rotatedExpected) => {
    const project = (matrix: number[]) => [
      source.width / 2 + matrix[0]! * (64 - source.width / 2) + matrix[2]! * (40 - source.height / 2) + matrix[4]!,
      source.height / 2 + matrix[1]! * (64 - source.width / 2) + matrix[3]! * (40 - source.height / 2) + matrix[5]!,
    ];
    const flipped = transformPhoto(matrix, source, rect, viewport, action);
    expect(project(flipped.matrix)).toEqual(expected);
    expect(flipped.rect).toEqual(rect);
    const rotated = transformPhoto(matrix, source, rect, viewport, "right");
    expect(project(transformPhoto(rotated.matrix, source, rotated.rect, viewport, action).matrix)).toEqual(
      rotatedExpected,
    );
  },
);

it("rotates the selected region clockwise, fits it in the viewport, and reverses without loss", () => {
  const right = transformPhoto(matrix, source, rect, viewport, "right");
  expect(right.rect).toEqual({ x: 220, y: 80, width: 360, height: 640 });
  const restored = transformPhoto(right.matrix, source, right.rect, viewport, "left");
  restored.matrix.forEach((value, index) => expect(value).toBeCloseTo(matrix[index]!));
  expect(restored.rect).toEqual(rect);
  const narrow = transformPhoto(matrix, source, rect, { width: 320, height: 480 }, "right");
  expect(narrow.rect.x).toBeGreaterThanOrEqual(0);
  expect(narrow.rect.y).toBeGreaterThanOrEqual(0);
  expect(narrow.rect.x + narrow.rect.width).toBeLessThanOrEqual(320);
  expect(narrow.rect.y + narrow.rect.height).toBeLessThanOrEqual(480);
});

it("keeps the source crop and its centre when the preview shrinks on orientation/error reflow", () => {
  const next = resizePhotoViewport(matrix, source, rect, viewport, { width: 320, height: 480 });
  const scale = Math.hypot(next.matrix[0]!, next.matrix[1]!);
  expect(next.rect.width / scale).toBeCloseTo(rect.width);
  expect(next.rect.height / scale).toBeCloseTo(rect.height);
  expect(next.rect.x + next.rect.width / 2).toBeCloseTo(source.width / 2 + next.matrix[4]!);
  expect(next.rect.y + next.rect.height / 2).toBeCloseTo(source.height / 2 + next.matrix[5]!);
});

it("flips in screen coordinates after rotation and composes operations around an off-centre crop", () => {
  const region = { x: 120, y: 260, width: 240, height: 160 };
  const right = transformPhoto(matrix, source, region, viewport, "right");
  const flipped = transformPhoto(right.matrix, source, right.rect, viewport, "horizontal");
  expect(flipped.matrix[2]).toBe(1);
  expect(flipped.matrix[1]).toBe(1);
  const unflipped = transformPhoto(flipped.matrix, source, flipped.rect, viewport, "horizontal");
  unflipped.matrix.forEach((value, index) => expect(value).toBeCloseTo(right.matrix[index]!));
  expect(flipped.rect).toEqual(right.rect);
});
