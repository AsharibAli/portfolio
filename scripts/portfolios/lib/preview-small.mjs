/**
 * The small homepage previews: public/previews/480/<id>.webp (480×300), downscaled from the
 * 960×600 capture for the phone sheet's thumbnail (about 150 CSS px wide, so about 450 device px
 * at 3×), where the full capture would download twice the pixels it can show.
 *
 * The scaling runs in headless Chrome (canvas, high-quality smoothing), which the capture already
 * drives, so the tool scripts need no image library of their own.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const SMALL_PREVIEW_WIDTH = 480;
const QUALITY = 0.78;

/** Writes `<previewDir>/480/<id>.webp` for each id that has a `<previewDir>/<id>.webp`. */
export async function writeSmallPreviews(browser, previewDir, ids) {
  const smallDir = join(previewDir, String(SMALL_PREVIEW_WIDTH));
  mkdirSync(smallDir, { recursive: true });
  const page = await browser.newPage();
  const results = [];
  try {
    for (const id of ids) {
      const source = join(previewDir, `${id}.webp`);
      if (!existsSync(source)) {
        results.push(`✗ ${id}: no ${id}.webp to scale`);
        continue;
      }
      try {
        const dataUrl = await page.evaluate(
          async (src, width, quality) => {
            const image = new Image();
            image.src = src;
            await image.decode();
            const canvas = document.createElement("canvas");
            canvas.width = width;
            canvas.height = Math.round((image.naturalHeight * width) / image.naturalWidth);
            const context = canvas.getContext("2d");
            context.imageSmoothingEnabled = true;
            context.imageSmoothingQuality = "high";
            context.drawImage(image, 0, 0, canvas.width, canvas.height);
            return canvas.toDataURL("image/webp", quality);
          },
          `data:image/webp;base64,${readFileSync(source).toString("base64")}`,
          SMALL_PREVIEW_WIDTH,
          QUALITY,
        );
        if (!dataUrl.startsWith("data:image/webp")) throw new Error("this Chrome cannot encode WebP");
        writeFileSync(join(smallDir, `${id}.webp`), Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64"));
        results.push(`✓ ${id}`);
      } catch (error) {
        results.push(`✗ ${id}: ${String(error.message ?? error).split("\n")[0]}`);
      }
    }
  } finally {
    await page.close();
  }
  return results;
}
