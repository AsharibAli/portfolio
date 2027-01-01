/**
 * Each preview comes in two sizes: public/previews/<id>.webp (960×600) and a copy scaled to
 * 480×300 in public/previews/480/ for the phone sheet's thumbnail (scripts/portfolios/capture-previews.mjs
 * writes both). The panel and the neighbour preloads share one srcset and sizes, so a preload warms
 * exactly the file the panel then picks.
 */
export const SMALL_PREVIEW_WIDTH = 480;

/** The rendered frame: about 40% of the phone sheet, about 45vw on tablets, at most --side (44rem) on desktop. */
export const PREVIEW_SIZES = "(max-width: 699px) 40vw, (max-width: 1199px) 45vw, 44rem";

/** The newest design's card: the full width of a phone, the panel's own width from tablets up. */
export const NEWEST_SIZES = "(max-width: 699px) calc(100vw - 62px), (max-width: 1199px) 45vw, 44rem";

export const previewSrc = (id: number) => `/previews/${id}.webp`;

export const previewSrcSet = (id: number) =>
  `/previews/${SMALL_PREVIEW_WIDTH}/${id}.webp ${SMALL_PREVIEW_WIDTH}w, /previews/${id}.webp 960w`;

/**
 * Which portfolios have a preview thumbnail in both sizes. The server reads the folders and
 * sends the ids as compact ranges ("1-200,203"), not a 365-number array.
 * Shared by src/app/page.tsx (server) and gallery.tsx (client).
 */
export function encodeIds(ids: number[]): string {
  const sorted = [...new Set(ids)].sort((a, b) => a - b);
  const ranges: string[] = [];
  for (let i = 0; i < sorted.length; i += 1) {
    const start = sorted[i];
    while (sorted[i + 1] === sorted[i] + 1) i += 1;
    ranges.push(start === sorted[i] ? `${start}` : `${start}-${sorted[i]}`);
  }
  return ranges.join(",");
}

export function decodeIds(text: string): Set<number> {
  const ids = new Set<number>();
  for (const range of text.split(",")) {
    const [start, end = start] = range.split("-").map(Number);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    for (let id = start; id <= end; id += 1) ids.add(id);
  }
  return ids;
}
