export const IMAGE_DISPLAY_WIDTH_ATTRIBUTE = "displayWidth";

export type ImageMarkdownMetadata = {
  alt: string;
  displayWidth: number | null;
};

const OBSIDIAN_IMAGE_SIZE_SUFFIX = /^(.*)\|(\d+)(?:x\d+)?$/s;

export function normalizeImageDisplayWidth(value: unknown): number | null {
  const width = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(width) || width <= 0) return null;
  return width;
}

/**
 * Parses the portable Obsidian image-size suffix without treating a numeric
 * alt by itself as layout metadata. `alt|300x200` is accepted on import, but
 * KakDela serializes the width-only form.
 */
export function parseImageMarkdownMetadata(value: unknown): ImageMarkdownMetadata {
  const alt = typeof value === "string" ? value : "";
  const match = OBSIDIAN_IMAGE_SIZE_SUFFIX.exec(alt);
  if (!match) return { alt, displayWidth: null };

  const displayWidth = normalizeImageDisplayWidth(match[2]);
  if (displayWidth === null) return { alt, displayWidth: null };
  return { alt: match[1] ?? "", displayWidth };
}

export function serializeImageMarkdownMetadata(
  alt: unknown,
  displayWidth: unknown,
): string {
  const text = typeof alt === "string" ? alt : "";
  const width = normalizeImageDisplayWidth(displayWidth);
  return width === null ? text : `${text}|${width}`;
}
