import { markdownStructure } from "@/lib/markdown-structure";

/** Presentation marks inside a semantic token must never discard authored text. */
export function portablePhrasingText(node: unknown): string {
  if (!node || typeof node !== "object") return "";
  const value = node as { value?: unknown; children?: unknown[] };
  if (typeof value.value === "string") return value.value;
  return value.children?.map(portablePhrasingText).join("") ?? "";
}

/** GFM adds an outer escape layer around inline syntax in pipe-table cells. */
export function escapePortableTableText(value: string, stack: readonly string[]): string {
  return stack.includes("tableCell") ? value.replace(/\\/g, "\\\\").replace(/\|/g, "\\|") : value;
}

/** Custom inline constructs cannot change an image's literal CommonMark alt. */
export function preserveSourceImageAlt(tree: unknown, source: unknown): void {
  if (typeof source !== "string" || !source.includes("![")) return;
  const images = new Map(markdownStructure(source).images.map((image) => [image.from, image.alt]));
  const visit = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const value = node as {
      type?: string;
      alt?: string;
      children?: unknown[];
      position?: { start: { offset?: number } };
    };
    if (value.type === "image" || value.type === "imageReference") {
      const from = value.position?.start.offset;
      const alt = from === undefined ? undefined : images.get(from);
      if (alt !== undefined) value.alt = alt;
    }
    value.children?.forEach(visit);
  };
  visit(tree);
}
