/**
 * Venue map helpers, safe to use in the browser and on the server.
 *
 * An event's venue can have a position (lat/lng) and a map picture made once
 * from OpenStreetMap tiles when an admin sets it (lib/venueMapServer.ts), so
 * visitors never load tiles from OpenStreetMap themselves.
 */

export type LatLng = { lat: number; lng: number };

/** What's stored on the event: the position and the picture made from it. */
export type VenueLocation = LatLng & { mapUrl: string };

/** Zoom used for the picture: streets and their names, a few blocks around the venue. */
export const VENUE_MAP_ZOOM = 16;
/** Picture size in pixels (2:1). The venue is always the exact centre. */
export const VENUE_MAP_SIZE = { width: 1200, height: 600 };

const valid = (lat: number, lng: number): LatLng | null =>
  Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0)
    ? { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6 }
    : null;

const NUM = String.raw`-?\d{1,3}(?:\.\d+)?`;

/**
 * Reads a position from what an admin pastes:
 *  - "6.4253, 3.4219" (as copied from Google Maps' right-click menu)
 *  - a full Google Maps link (place links carry the exact pin as !3d…!4d…;
 *    otherwise the map centre @lat,lng, or ?q= / ?query= / ?ll= / ?destination=)
 *  - an OpenStreetMap link (?mlat=&mlon= or #map=zoom/lat/lng)
 * Short links (maps.app.goo.gl) must be expanded first (see isShortMapLink).
 */
export function parseMapPosition(input: string): LatLng | null {
  const text = decodeSafe(input.trim());
  if (!text) return null;

  const plain = text.match(new RegExp(`^(${NUM})\\s*[, ]\\s*(${NUM})$`));
  if (plain) return valid(Number(plain[1]), Number(plain[2]));

  // Google place pin: the most exact, so it wins over the map centre
  const pin = text.match(new RegExp(`!3d(${NUM})!4d(${NUM})`));
  if (pin) return valid(Number(pin[1]), Number(pin[2]));

  const osmMarker = text.match(new RegExp(`[?&]mlat=(${NUM}).*?[?&]mlon=(${NUM})`));
  if (osmMarker) return valid(Number(osmMarker[1]), Number(osmMarker[2]));

  const query = text.match(new RegExp(`[?&](?:q|query|ll|destination|daddr)=(${NUM})\\s*,\\s*(${NUM})`));
  if (query) return valid(Number(query[1]), Number(query[2]));

  const centre = text.match(new RegExp(`@(${NUM}),(${NUM})`));
  if (centre) return valid(Number(centre[1]), Number(centre[2]));

  const osmHash = text.match(new RegExp(`#map=\\d{1,2}/(${NUM})/(${NUM})`));
  if (osmHash) return valid(Number(osmHash[1]), Number(osmHash[2]));

  return null;
}

function decodeSafe(s: string) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** Google's short share links, which must be followed to find the position. */
export function isShortMapLink(input: string): boolean {
  try {
    const u = new URL(input.trim());
    return u.protocol === "https:" && (u.hostname === "maps.app.goo.gl" || (u.hostname === "goo.gl" && u.pathname.startsWith("/maps")));
  } catch {
    return false;
  }
}

/** Straight-line distance in km (haversine). */
export function distanceKm(a: LatLng, b: LatLng): number {
  const R = 6371;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** "850 m", "4.2 km", "31 km" */
export function formatDistance(km: number): string {
  if (km < 1) return `${Math.max(10, Math.round((km * 1000) / 10) * 10)} m`;
  if (km < 10) return `${km.toFixed(1)} km`;
  return `${Math.round(km).toLocaleString("en-NG")} km`;
}

/** Position → global pixel at a zoom (Web Mercator, 256px tiles), as map tiles use. */
export function toWorldPixel({ lat, lng }: LatLng, zoom: number): { x: number; y: number } {
  const scale = 256 * 2 ** zoom;
  const s = Math.sin((Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180);
  return {
    x: ((lng + 180) / 360) * scale,
    y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * scale,
  };
}

/**
 * Directions to the venue: Apple Maps on iPhone/iPad, Google Maps elsewhere.
 * No key needed; the visitor's own maps app works out the route.
 */
export function directionsUrl(pos: LatLng, label: string, apple: boolean): string {
  const ll = `${pos.lat},${pos.lng}`;
  return apple
    ? `https://maps.apple.com/?daddr=${ll}&q=${encodeURIComponent(label)}`
    : `https://www.google.com/maps/dir/?api=1&destination=${ll}`;
}

export const isAppleDevice = () =>
  typeof navigator !== "undefined" &&
  (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));
