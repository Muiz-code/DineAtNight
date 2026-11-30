/**
 * Browser only: make an uploaded image a sensible size before it goes to
 * Firebase Storage. Images are shown on the site as the stored file (no Vercel
 * optimization, see lib/imageLoader.ts), so a 6 MB phone photo would otherwise
 * be downloaded at 6 MB by every visitor.
 *
 * Longest side capped (default 1600px), saved as WebP. Used by ImageUpload and
 * MultiImageUpload (vendor form, admin vendors/events/shop).
 *
 * `forEmail`: pictures in admin-written emails (lib/emailUploads.ts). Saved as
 * JPEG (PNG when it may be transparent) because Outlook for Windows can't show
 * WebP, and WebP/AVIF originals are always converted even if not smaller.
 *
 * Returns null when the original should be uploaded as it is: GIF (may be
 * animated), SVG, a photo the browser can't read (HEIC in Chrome), or when
 * shrinking wouldn't make it smaller.
 */

export type ShrunkImage = { blob: Blob; ext: string; type: string };

export const UPLOAD_MAX_SIDE = 1600;
/** Menus need legible text, so they're allowed a little bigger */
export const MENU_MAX_SIDE = 2048;
const QUALITY = 0.85;

/** Scale factor so the longest side fits maxSide (never enlarges). */
export function fitScale(width: number, height: number, maxSide: number): number {
  const longest = Math.max(width, height);
  return longest > maxSide ? maxSide / longest : 1;
}

/**
 * Canvas → WebP. Older Safari can't encode WebP (it silently returns PNG):
 * then JPEG, or PNG when the picture may have transparency (logos).
 */
export async function encodeCanvas(
  canvas: HTMLCanvasElement,
  { quality = QUALITY, mayHaveAlpha = false, webp = true }: { quality?: number; mayHaveAlpha?: boolean; webp?: boolean } = {},
): Promise<ShrunkImage | null> {
  const toBlob = (type: string) => new Promise<Blob | null>((r) => canvas.toBlob(r, type, quality));
  let blob = webp ? await toBlob("image/webp") : null;
  if (!blob || blob.type !== "image/webp") blob = await toBlob(mayHaveAlpha ? "image/png" : "image/jpeg");
  if (!blob) return null;
  const ext = blob.type === "image/webp" ? "webp" : blob.type === "image/png" ? "png" : "jpg";
  return { blob, ext, type: blob.type };
}

export async function shrinkImage(
  file: Blob,
  {
    maxSide = UPLOAD_MAX_SIDE,
    quality = QUALITY,
    forEmail = false,
  }: { maxSide?: number; quality?: number; forEmail?: boolean } = {},
): Promise<ShrunkImage | null> {
  if (!file.type.startsWith("image/") || /gif|svg/.test(file.type)) return null;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    return null; // e.g. HEIC in Chrome: upload as it is
  }
  try {
    const scale = fitScale(bitmap.width, bitmap.height, maxSide);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const out = await encodeCanvas(canvas, { quality, mayHaveAlpha: /png|webp|avif/.test(file.type), webp: !forEmail });
    // Emails can only use the original as it is if it's already a JPEG or PNG
    const originalUsable = !forEmail || /jpe?g|png/.test(file.type);
    // Nothing gained (already small, same size): keep the original
    if (!out || (scale === 1 && out.blob.size >= file.size && originalUsable)) return null;
    return out;
  } catch {
    return null;
  } finally {
    bitmap.close();
  }
}
