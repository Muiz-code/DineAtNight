/**
 * Logo background removal (admin logo editor, app/admin/_components/LogoEditor.tsx).
 * Works on raw RGBA pixels so it runs in the browser and in tests.
 *
 * 1. The background colour is the most common colour along the image's edge.
 * 2. Pixels close to it become transparent. "edges" only clears background
 *    joined to the border (a white box around a logo); "everywhere" also clears
 *    it inside shapes (the inside of an oval, the holes in letters).
 * 3. Pixels a little further away fade out over a soft band, and their colour
 *    has the background mixed out, so edges stay smooth with no white fringe.
 * 4. Empty margins are trimmed so the logo fills its tile.
 */

export type Pixels = { data: Uint8ClampedArray; width: number; height: number };
export type RemoveMode = "edges" | "everywhere";
export type RemoveOptions = {
  mode?: RemoveMode;
  /** 0–100: how different from the background a colour may be and still go. */
  tolerance?: number;
  /** Trim transparent margins afterwards. */
  trim?: boolean;
};
export type RemoveResult = Pixels & { background: [number, number, number] | null; removed: number };

const MAX_DIST = Math.sqrt(3 * 255 * 255);

/** Most common opaque colour along the border (colours grouped in steps of 8), or null if the edge is see-through. */
export function borderColour({ data, width, height }: Pixels): [number, number, number] | null {
  const counts = new Map<number, { n: number; r: number; g: number; b: number }>();
  let opaque = 0;
  let total = 0;
  const add = (x: number, y: number) => {
    const i = (y * width + x) * 4;
    total++;
    if (data[i + 3] < 200) return;
    opaque++;
    const key = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
    const c = counts.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
    c.n++;
    c.r += data[i];
    c.g += data[i + 1];
    c.b += data[i + 2];
    counts.set(key, c);
  };
  for (let x = 0; x < width; x++) {
    add(x, 0);
    if (height > 1) add(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    add(0, y);
    if (width > 1) add(width - 1, y);
  }
  if (!total || opaque / total < 0.5) return null;
  let best: { n: number; r: number; g: number; b: number } | null = null;
  for (const c of counts.values()) if (!best || c.n > best.n) best = c;
  return best ? [Math.round(best.r / best.n), Math.round(best.g / best.n), Math.round(best.b / best.n)] : null;
}

/** Crops to the visible part (alpha > 8) plus a small margin. */
export function trimTransparent(px: Pixels, marginRatio = 0.03): Pixels {
  const { data, width, height } = px;
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 8) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return px; // nothing visible: leave it
  const m = Math.round(Math.max(maxX - minX, maxY - minY) * marginRatio);
  minX = Math.max(0, minX - m);
  minY = Math.max(0, minY - m);
  maxX = Math.min(width - 1, maxX + m);
  maxY = Math.min(height - 1, maxY + m);
  const w = maxX - minX + 1;
  const h = maxY - minY + 1;
  if (w === width && h === height) return px;
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const from = ((y + minY) * width + minX) * 4;
    out.set(data.subarray(from, from + w * 4), y * w * 4);
  }
  return { data: out, width: w, height: h };
}

export function removeBackground(px: Pixels, opts: RemoveOptions = {}): RemoveResult {
  const { mode = "edges", tolerance = 18, trim = true } = opts;
  const { width, height } = px;
  const data = new Uint8ClampedArray(px.data);
  const bg = borderColour(px);
  if (!bg) {
    const res = trim ? trimTransparent({ data, width, height }) : { data, width, height };
    return { ...res, background: null, removed: 0 };
  }

  const tol = (Math.min(100, Math.max(0, tolerance)) / 100) * MAX_DIST;
  const soft = Math.max(12, tol * 0.6);
  const reach = tol + soft;
  const n = width * height;
  const dist = new Float32Array(n);
  for (let p = 0; p < n; p++) {
    const i = p * 4;
    const dr = data[i] - bg[0], dg = data[i + 1] - bg[1], db = data[i + 2] - bg[2];
    dist[p] = Math.sqrt(dr * dr + dg * dg + db * db);
  }

  // Which pixels may change
  let inMask: Uint8Array;
  if (mode === "everywhere") {
    inMask = new Uint8Array(n);
    for (let p = 0; p < n; p++) if (dist[p] <= reach) inMask[p] = 1;
  } else {
    inMask = new Uint8Array(n);
    const queue = new Int32Array(n);
    let head = 0, tail = 0;
    const push = (p: number) => {
      if (!inMask[p] && dist[p] <= reach) {
        inMask[p] = 1;
        queue[tail++] = p;
      }
    };
    for (let x = 0; x < width; x++) {
      push(x);
      push((height - 1) * width + x);
    }
    for (let y = 0; y < height; y++) {
      push(y * width);
      push(y * width + width - 1);
    }
    while (head < tail) {
      const p = queue[head++];
      const x = p % width;
      const y = (p - x) / width;
      // Only spread through clear background, so a soft edge pixel doesn't leak into the logo
      if (dist[p] > tol) continue;
      if (x > 0) push(p - 1);
      if (x < width - 1) push(p + 1);
      if (y > 0) push(p - width);
      if (y < height - 1) push(p + width);
    }
  }

  let removed = 0;
  for (let p = 0; p < n; p++) {
    if (!inMask[p]) continue;
    const i = p * 4;
    const a = Math.min(1, Math.max(0, (dist[p] - tol) / soft));
    if (a <= 0) {
      data[i + 3] = 0;
      removed++;
      continue;
    }
    if (a < 1) {
      // Take the background back out of the colour, then fade
      for (let c = 0; c < 3; c++) data[i + c] = (data[i + c] - bg[c] * (1 - a)) / a;
      data[i + 3] = Math.round(data[i + 3] * a);
    }
  }

  const res = trim ? trimTransparent({ data, width, height }) : { data, width, height };
  return { ...res, background: bg, removed };
}
