import { readdirSync } from "node:fs";
import { join } from "node:path";

import { Gallery } from "@/components/gallery/gallery";
import { SMALL_PREVIEW_WIDTH, encodeIds } from "@/components/gallery/preview-ids";
import { getResumeData } from "@/lib/data";

/**
 * Which preview thumbnails exist, read when the page renders (at build time: the page is
 * static), so the gallery never requests one that isn't there. Null when the folder can't be
 * read; the gallery then tries every id and remembers the ones that fail.
 */
function readPreviewIds(): string | null {
  try {
    const folder = join(/* turbopackIgnore: true */ process.cwd(), "public", "previews");
    // Listed only with both sizes, since the browser picks either one from the srcset.
    const small = new Set(readdirSync(join(folder, String(SMALL_PREVIEW_WIDTH))));
    return encodeIds(
      readdirSync(folder).flatMap((file) => {
        const match = /^(\d+)\.webp$/.exec(file);
        return match && small.has(file) ? [Number(match[1])] : [];
      }),
    );
  } catch {
    return null;
  }
}

/**
 * The index of every portfolio experience (see src/portfolios/registry.ts).
 * Each dot is one portfolio (/1, /2, …); all of them render the same
 * src/data/resume-data.json. The classic detailed view lives at /full.
 */
export default async function HomePage() {
  const data = await getResumeData();
  return <Gallery name={data.name} about={data.about} previews={readPreviewIds()} />;
}
