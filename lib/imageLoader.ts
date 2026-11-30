/**
 * Site-wide next/image loader (next.config.ts → images.loaderFile).
 *
 * We don't use Vercel Image Optimization at all: its free plan allows 5,000
 * transformations a month, and once that ran out new thumbnails stopped
 * loading (blank tiles in the gallery). Every image is served as the file it
 * is, so images must already be a sensible size:
 *   - gallery photos: pre-made 480/960/1920px WebP copies, picked per width by
 *     galleryLoader() (lib/galleryImages.ts), which overrides this loader
 *   - files in assets/: keep them small (≤1600px wide, logos as WebP)
 *
 * The "#w=" fragment never reaches the server (same file, same cache); it
 * tells next/image the loader honours the width it asked for.
 */
import type { ImageLoaderProps } from "next/image";

export default function imageLoader({ src, width }: ImageLoaderProps): string {
  return src.includes("#") ? src : `${src}#w=${width}`;
}
