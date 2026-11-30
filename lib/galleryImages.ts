/**
 * Pre-made sizes of gallery photos, so the site doesn't use Vercel Image
 * Optimization for them (its free plan allows 5,000 transformations a month;
 * 821 gallery photos × several widths × formats used it all up).
 *
 * Each photo gets WebP copies 480, 960 and 1920px wide, stored in Firebase
 * Storage under gallery/optimized/ and listed on the gallery doc as
 * `optimized`. They're made:
 *   - for existing photos: once, by scripts/optimize-gallery-images.mjs
 *   - for new uploads: in the browser by the admin gallery page (makeVariants)
 *
 * `galleryLoader(item)` gives next/image a loader that picks the right copy, so
 * no request goes to Vercel's optimizer. A photo without copies yet returns
 * undefined, and next/image falls back to the normal optimizer.
 */
import type { ImageLoader } from "next/image";

export const GALLERY_WIDTHS = [480, 960, 1920] as const;
export type GalleryWidth = (typeof GALLERY_WIDTHS)[number];
export type GalleryVariants = Partial<Record<`w${GalleryWidth}`, string>>;

type WithVariants = { optimized?: GalleryVariants | null };

/** The smallest pre-made copy at least `width` wide (else the largest there is). */
export function galleryVariantUrl(item: WithVariants, width: number): string | null {
  const o = item.optimized;
  if (!o) return null;
  const available = GALLERY_WIDTHS.filter((w) => o[`w${w}`]);
  if (!available.length) return null;
  const w = available.find((x) => x >= width) ?? available[available.length - 1];
  return o[`w${w}`]!;
}

/** next/image loader for a gallery photo with pre-made copies; undefined if it has none. */
export function galleryLoader(item: WithVariants): ImageLoader | undefined {
  if (!galleryVariantUrl(item, 1)) return undefined;
  // The "#w=" fragment never reaches the server (same file, same cache); it
  // tells next/image the loader honours the width it asked for.
  return ({ width }) => `${galleryVariantUrl(item, width)}#w=${width}`;
}

/** Full-screen view: the largest copy, else the original. */
export function galleryFullUrl(item: WithVariants & { src: unknown }): string {
  return galleryVariantUrl(item, 1920) ?? (typeof item.src === "string" ? item.src : "");
}

/**
 * Browser only: make the WebP copies of a photo before upload. Returns
 * nothing it can't make (e.g. HEIC on Chrome); the photo then falls back to
 * Vercel's optimizer, which still works.
 */
export async function makeVariants(file: Blob): Promise<{ width: GalleryWidth; blob: Blob; ext: string }[]> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    return [];
  }
  const out: { width: GalleryWidth; blob: Blob; ext: string }[] = [];
  try {
    for (const width of GALLERY_WIDTHS) {
      const scale = Math.min(1, width / bitmap.width);
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(bitmap.width * scale);
      canvas.height = Math.round(bitmap.height * scale);
      const ctx = canvas.getContext("2d");
      if (!ctx) break;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const quality = width >= 1920 ? 0.82 : 0.78;
      let blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/webp", quality));
      // Older Safari can't encode WebP and silently returns PNG: use JPEG instead
      if (!blob || blob.type !== "image/webp") {
        blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", quality));
      }
      if (!blob) break;
      out.push({ width, blob, ext: blob.type === "image/webp" ? "webp" : "jpg" });
    }
  } finally {
    bitmap.close();
  }
  return out.length === GALLERY_WIDTHS.length ? out : [];
}
