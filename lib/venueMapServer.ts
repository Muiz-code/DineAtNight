/**
 * Server only: makes an event's venue map picture from OpenStreetMap tiles.
 *
 * Runs once when an admin sets the venue's position (POST /api/admin/venue-map),
 * never per visitor, so we stay well within OpenStreetMap's tile usage policy
 * (https://operations.osmfoundation.org/policies/tiles/). The picture is
 * darkened to suit the site and stored in Firebase Storage; the pin and the
 * "© OpenStreetMap contributors" credit are drawn on top by the page.
 */

import sharp from "sharp";
import { uploadStorageFile } from "./firebase-admin";
import { isShortMapLink, parseMapPosition, toWorldPixel, VENUE_MAP_SIZE, VENUE_MAP_ZOOM, type LatLng, type VenueLocation } from "./venueMap";

const TILE = 256;
const TILE_URL = (z: number, x: number, y: number) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
// OpenStreetMap asks every app to identify itself
const USER_AGENT = "venue-map/1.0 (one static map per event venue)";

async function fetchWithTimeout(url: string, init: RequestInit = {}, ms = 10_000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal, headers: { "User-Agent": USER_AGENT, ...(init.headers ?? {}) } });
  } finally {
    clearTimeout(t);
  }
}

/** The tiles a picture centred on `pos` needs, and where each one goes. */
export function tilePlan(pos: LatLng, zoom = VENUE_MAP_ZOOM, size = VENUE_MAP_SIZE) {
  const c = toWorldPixel(pos, zoom);
  const left = Math.round(c.x - size.width / 2);
  const top = Math.round(c.y - size.height / 2);
  const tiles: { x: number; y: number; left: number; top: number }[] = [];
  const n = 2 ** zoom;
  for (let ty = Math.floor(top / TILE); ty <= Math.floor((top + size.height - 1) / TILE); ty++) {
    for (let tx = Math.floor(left / TILE); tx <= Math.floor((left + size.width - 1) / TILE); tx++) {
      if (ty < 0 || ty >= n) continue;
      tiles.push({ x: ((tx % n) + n) % n, y: ty, left: tx * TILE - left, top: ty * TILE - top });
    }
  }
  return tiles;
}

/** Joins the tiles into one darkened WebP picture, the venue at the exact centre. */
export async function renderVenueMap(pos: LatLng): Promise<Buffer> {
  const plan = tilePlan(pos);
  const images: (Buffer | null)[] = new Array(plan.length).fill(null);
  // A few at a time, to be gentle on the tile servers
  for (let i = 0; i < plan.length; i += 4) {
    await Promise.all(
      plan.slice(i, i + 4).map(async (t, j) => {
        const res = await fetchWithTimeout(TILE_URL(VENUE_MAP_ZOOM, t.x, t.y));
        if (!res.ok) throw new Error(`tile ${t.x}/${t.y}: HTTP ${res.status}`);
        images[i + j] = Buffer.from(await res.arrayBuffer());
      }),
    );
  }
  // sharp only places pieces that fit inside the picture, so edge tiles are cropped first
  const pieces = await Promise.all(
    plan.map(async (t, i) => {
      const input = images[i];
      if (!input) return null;
      const cropL = Math.max(0, -t.left), cropT = Math.max(0, -t.top);
      const w = Math.min(TILE - cropL, VENUE_MAP_SIZE.width - Math.max(0, t.left));
      const h = Math.min(TILE - cropT, VENUE_MAP_SIZE.height - Math.max(0, t.top));
      if (w <= 0 || h <= 0) return null;
      const piece = await sharp(input).extract({ left: cropL, top: cropT, width: w, height: h }).png().toBuffer();
      return { input: piece, left: Math.max(0, t.left), top: Math.max(0, t.top) };
    }),
  );
  const map = await sharp({
    create: { width: VENUE_MAP_SIZE.width, height: VENUE_MAP_SIZE.height, channels: 3, background: "#e8e8e8" },
  })
    .composite(pieces.filter((p): p is NonNullable<typeof p> => !!p))
    .png()
    .toBuffer();

  // Dark style: invert, turn the hues back (water stays blue), soften
  return sharp(map)
    .negate({ alpha: false })
    .modulate({ hue: 180, saturation: 0.55, brightness: 0.95 })
    .linear(0.92, 4)
    .webp({ quality: 82, effort: 5 })
    .toBuffer();
}

/** Follows a maps.app.goo.gl link (a few redirects, Google hosts only) to the full link. */
export async function expandShortLink(url: string): Promise<string> {
  let current = url.trim();
  for (let hop = 0; hop < 5; hop++) {
    const res = await fetchWithTimeout(current, { redirect: "manual" });
    const next = res.headers.get("location");
    if (!next || res.status < 300 || res.status >= 400) return current;
    const u = new URL(next, current);
    if (!/(^|\.)google\.[a-z.]+$|(^|\.)goo\.gl$/.test(u.hostname)) return current;
    current = u.toString();
    if (parseMapPosition(current)) return current;
  }
  return current;
}

/** Address → position, through OpenStreetMap's own search (Nigeria first). */
export async function findAddress(address: string): Promise<LatLng | null> {
  const q = new URLSearchParams({ q: address, format: "jsonv2", limit: "1", countrycodes: "ng" });
  const res = await fetchWithTimeout(`https://nominatim.openstreetmap.org/search?${q}`, { headers: { "Accept-Language": "en" } });
  if (!res.ok) throw new Error(`nominatim HTTP ${res.status}`);
  const [hit] = (await res.json()) as { lat: string; lon: string }[];
  return hit ? parseMapPosition(`${hit.lat}, ${hit.lon}`) : null;
}

/** Makes and stores the picture. Same position → same file, so re-saving doesn't pile up copies. */
export async function createVenueLocation(pos: LatLng): Promise<VenueLocation> {
  const webp = await renderVenueMap(pos);
  const name = `${pos.lat.toFixed(6)}_${pos.lng.toFixed(6)}_z${VENUE_MAP_ZOOM}`.replace(/-/g, "m");
  const mapUrl = await uploadStorageFile(`events/maps/${name}.webp`, webp, "image/webp");
  return { ...pos, mapUrl };
}

export { isShortMapLink };
