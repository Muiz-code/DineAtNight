import { describe, expect, it } from "vitest";
import { galleryFullUrl, galleryLoader, galleryVariantUrl } from "@/lib/galleryImages";

const item = { src: "https://orig/a.jpg", optimized: { w480: "https://o/480.webp", w960: "https://o/960.webp", w1920: "https://o/1920.webp" } };

describe("gallery pre-made sizes", () => {
  it("picks the smallest copy that's wide enough, else the largest", () => {
    expect(galleryVariantUrl(item, 300)).toBe("https://o/480.webp");
    expect(galleryVariantUrl(item, 640)).toBe("https://o/960.webp");
    expect(galleryVariantUrl(item, 1920)).toBe("https://o/1920.webp");
    expect(galleryVariantUrl(item, 3840)).toBe("https://o/1920.webp");
    expect(galleryVariantUrl({ optimized: { w480: "x" } }, 2000)).toBe("x");
  });

  it("the loader never points at Vercel's optimizer and reports the width", () => {
    const loader = galleryLoader(item)!;
    expect(loader({ src: item.src, width: 828 })).toBe("https://o/960.webp#w=828");
  });

  it("photos without copies keep the normal optimizer; full-screen falls back to the original", () => {
    expect(galleryLoader({ src: "x" } as never)).toBeUndefined();
    expect(galleryLoader({ optimized: {} })).toBeUndefined();
    expect(galleryFullUrl(item)).toBe("https://o/1920.webp");
    expect(galleryFullUrl({ src: "https://orig/b.jpg" })).toBe("https://orig/b.jpg");
  });
});

import { fitScale, MENU_MAX_SIDE, UPLOAD_MAX_SIDE } from "@/lib/shrinkImage";

describe("upload shrinking", () => {
  it("caps the longest side and never enlarges", () => {
    expect(fitScale(4000, 3000, UPLOAD_MAX_SIDE)).toBe(0.4); // 4000x3000 → 1600x1200
    expect(fitScale(1170, 2532, MENU_MAX_SIDE)).toBeCloseTo(2048 / 2532); // tall menu screenshot
    expect(fitScale(800, 600, UPLOAD_MAX_SIDE)).toBe(1);
  });
});
