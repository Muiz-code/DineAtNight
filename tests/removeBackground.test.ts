import { describe, expect, it } from "vitest";
import { borderColour, removeBackground, trimTransparent, type Pixels } from "@/lib/removeBackground";

/** A white box with a yellow square ring in the middle; white inside the ring too. */
function ringLogo(size = 40): Pixels {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const inRing = x >= 10 && x < 30 && y >= 10 && y < 30;
      const inHole = x >= 14 && x < 26 && y >= 14 && y < 26;
      const yellow = inRing && !inHole;
      data.set(yellow ? [255, 204, 0, 255] : [255, 255, 255, 255], i);
    }
  }
  return { data, width: size, height: size };
}
const alphaAt = (px: Pixels, x: number, y: number) => px.data[(y * px.width + x) * 4 + 3];

describe("removeBackground", () => {
  it("finds the box colour", () => {
    expect(borderColour(ringLogo())).toEqual([255, 255, 255]);
  });

  it("'around the logo' clears the box but keeps the inside of shapes, and trims", () => {
    const out = removeBackground(ringLogo(), { mode: "edges", trim: true });
    // Trimmed to the 20px ring plus a small margin
    expect(out.width).toBeLessThan(24);
    expect(out.height).toBeLessThan(24);
    const off = (out.width - 20) / 2;
    expect(alphaAt(out, Math.floor(off + 10), Math.floor(off + 10))).toBe(255); // inside the hole: kept
    expect(alphaAt(out, Math.floor(off + 1), Math.floor(off + 1))).toBe(255); // the ring
    expect(alphaAt(out, 0, 0)).toBe(0); // margin: cleared
  });

  it("'everywhere' also clears inside shapes", () => {
    const out = removeBackground(ringLogo(), { mode: "everywhere", trim: false });
    expect(alphaAt(out, 20, 20)).toBe(0); // the hole
    expect(alphaAt(out, 12, 12)).toBe(255); // the ring stays
    expect(alphaAt(out, 2, 2)).toBe(0);
    expect(out.removed).toBe(40 * 40 - (400 - 144));
  });

  it("fades near-background edge pixels and takes the white out of their colour", () => {
    const px = ringLogo();
    // An anti-aliased pixel: mostly white with a little yellow
    px.data.set([255, 245, 200, 255], (9 * 40 + 20) * 4);
    const out = removeBackground(px, { mode: "everywhere", trim: false, tolerance: 10 });
    const i = (9 * 40 + 20) * 4;
    expect(out.data[i + 3]).toBeGreaterThan(0);
    expect(out.data[i + 3]).toBeLessThan(255);
    expect(out.data[i + 2]).toBeLessThan(200); // less blue = less white mixed in
  });

  it("leaves a logo with no solid background alone (only trims)", () => {
    const px: Pixels = { data: new Uint8ClampedArray(10 * 10 * 4), width: 10, height: 10 };
    px.data.set([255, 0, 0, 255], (5 * 10 + 5) * 4);
    const out = removeBackground(px);
    expect(out.background).toBeNull();
    expect(out.width).toBe(1);
    expect(trimTransparent(px).height).toBe(1);
  });
});
