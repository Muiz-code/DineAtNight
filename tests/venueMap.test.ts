import { describe, expect, it } from "vitest";
import { directionsUrl, distanceKm, formatDistance, isShortMapLink, parseMapPosition, toWorldPixel, VENUE_MAP_SIZE } from "@/lib/venueMap";
import { tilePlan } from "@/lib/venueMapServer";

describe("parseMapPosition", () => {
  it("reads numbers copied from Google Maps", () => {
    expect(parseMapPosition("6.425434, 3.421965")).toEqual({ lat: 6.425434, lng: 3.421965 });
    expect(parseMapPosition("  6.4254 3.4219 ")).toEqual({ lat: 6.4254, lng: 3.4219 });
  });

  it("prefers a Google place's pin over the map centre", () => {
    const url =
      "https://www.google.com/maps/place/Federal+Palace+Hotel/@6.4230001,3.4050002,17z/data=!3m1!4b1!4m9!3m8!1s0x0:0x1!5m2!4m1!1i2!8m2!3d6.4227341!4d3.4085683";
    expect(parseMapPosition(url)).toEqual({ lat: 6.422734, lng: 3.408568 });
  });

  it("falls back to the map centre, or a q= / destination= position", () => {
    expect(parseMapPosition("https://www.google.com/maps/@6.4230001,3.4050002,15z")).toEqual({ lat: 6.423, lng: 3.405 });
    expect(parseMapPosition("https://maps.google.com/?q=6.42,3.40")).toEqual({ lat: 6.42, lng: 3.4 });
    expect(parseMapPosition("https://www.google.com/maps/dir/?api=1&destination=6.42%2C3.40")).toEqual({ lat: 6.42, lng: 3.4 });
  });

  it("reads OpenStreetMap links", () => {
    expect(parseMapPosition("https://www.openstreetmap.org/?mlat=6.4227&mlon=3.4085#map=18/6.4/3.4")).toEqual({ lat: 6.4227, lng: 3.4085 });
    expect(parseMapPosition("https://www.openstreetmap.org/#map=17/6.42273/3.40857")).toEqual({ lat: 6.42273, lng: 3.40857 });
  });

  it("rejects text without a position, and impossible numbers", () => {
    expect(parseMapPosition("Federal Palace Hotel")).toBeNull();
    expect(parseMapPosition("https://maps.app.goo.gl/AbCdEf123")).toBeNull();
    expect(parseMapPosition("95, 3.4")).toBeNull();
    expect(parseMapPosition("0, 0")).toBeNull();
    expect(parseMapPosition("")).toBeNull();
  });
});

describe("isShortMapLink", () => {
  it("spots Google's short share links only", () => {
    expect(isShortMapLink("https://maps.app.goo.gl/AbCdEf123")).toBe(true);
    expect(isShortMapLink("https://goo.gl/maps/AbC")).toBe(true);
    expect(isShortMapLink("https://evil.example/maps.app.goo.gl")).toBe(false);
    expect(isShortMapLink("not a link")).toBe(false);
  });
});

describe("distance", () => {
  it("measures straight-line km", () => {
    // Ikeja to Victoria Island: about 20 km as the crow flies
    const km = distanceKm({ lat: 6.6018, lng: 3.3515 }, { lat: 6.4281, lng: 3.4219 });
    expect(km).toBeGreaterThan(19);
    expect(km).toBeLessThan(22);
    expect(distanceKm({ lat: 6.4, lng: 3.4 }, { lat: 6.4, lng: 3.4 })).toBe(0);
  });

  it("formats metres, short and long distances", () => {
    expect(formatDistance(0.8456)).toBe("850 m");
    expect(formatDistance(0.001)).toBe("10 m");
    expect(formatDistance(4.24)).toBe("4.2 km");
    expect(formatDistance(31.02)).toBe("31 km");
  });
});

describe("map picture tiles", () => {
  it("puts the position at the picture's centre", () => {
    const pos = { lat: 6.425434, lng: 3.421965 };
    const z = 16;
    const c = toWorldPixel(pos, z);
    const plan = tilePlan(pos, z);
    // The tile holding the centre is placed so the centre lands at (width/2, height/2)
    const tx = Math.floor(c.x / 256);
    const ty = Math.floor(c.y / 256);
    const t = plan.find((p) => p.x === tx && p.y === ty)!;
    expect(Math.abs(t.left + (c.x - tx * 256) - VENUE_MAP_SIZE.width / 2)).toBeLessThanOrEqual(1);
    expect(Math.abs(t.top + (c.y - ty * 256) - VENUE_MAP_SIZE.height / 2)).toBeLessThanOrEqual(1);
  });

  it("covers the whole picture with no gaps", () => {
    const plan = tilePlan({ lat: 6.4254, lng: 3.4219 });
    expect(Math.min(...plan.map((t) => t.left))).toBeLessThanOrEqual(0);
    expect(Math.min(...plan.map((t) => t.top))).toBeLessThanOrEqual(0);
    expect(Math.max(...plan.map((t) => t.left + 256))).toBeGreaterThanOrEqual(VENUE_MAP_SIZE.width);
    expect(Math.max(...plan.map((t) => t.top + 256))).toBeGreaterThanOrEqual(VENUE_MAP_SIZE.height);
  });
});

describe("directionsUrl", () => {
  it("uses Apple Maps on Apple devices and Google Maps elsewhere", () => {
    const pos = { lat: 6.42, lng: 3.4 };
    expect(directionsUrl(pos, "Federal Palace", true)).toBe("https://maps.apple.com/?daddr=6.42,3.4&q=Federal%20Palace");
    expect(directionsUrl(pos, "Federal Palace", false)).toBe("https://www.google.com/maps/dir/?api=1&destination=6.42,3.4");
  });
});
