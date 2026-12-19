import type { Transform } from "@milkdown/kit/prose/transform";
import type { MediaPlacement } from "./media-transfer";

/** User edits reduce touched replacement intent to insertion. Synthetic media
 * completions additionally preserve the original order at a shared anchor. */
export function mapMediaPlacement(
  placement: MediaPlacement,
  transform: Pick<Transform, "mapping" | "docs" | "doc">,
  orders?: readonly (number | undefined)[],
): MediaPlacement | undefined {
  let { from, to } = placement;
  for (const [index, map] of transform.mapping.maps.entries()) {
    let touched = false,
      insertedStart: number | undefined,
      insertedEnd: number | undefined;
    map.forEach((start, end, nextStart, nextEnd) => {
      if (start <= to && end >= from) {
        touched = true;
        insertedStart = nextStart;
        insertedEnd = nextEnd;
      }
    });
    const start = map.mapResult(from, placement.kind === "file" ? 1 : -1),
      end = map.mapResult(to, 1);
    const synthetic = orders?.[index];
    if (start.deletedAcross && synthetic === undefined) return undefined;
    let nextFrom = start.pos;
    if (placement.kind === "images" && synthetic !== undefined && touched)
      nextFrom = (placement.order ?? 0) > synthetic ? insertedEnd! : insertedStart!;
    if (from !== to && !touched) {
      const nextDoc = transform.docs[index + 1] ?? transform.doc;
      touched = !transform.docs[index].slice(from, to).eq(nextDoc.slice(start.pos, end.pos));
    }
    to = placement.kind === "images" && touched ? nextFrom : end.pos;
    from = nextFrom;
  }
  return { ...placement, from, to };
}
