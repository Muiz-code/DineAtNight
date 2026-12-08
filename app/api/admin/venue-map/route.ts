import { NextRequest, NextResponse } from "next/server";
import { getAdminEmail } from "@/lib/session";
import { parseMapPosition, isShortMapLink, type LatLng } from "@/lib/venueMap";
import { createVenueLocation, expandShortLink, findAddress } from "@/lib/venueMapServer";

export const runtime = "nodejs";
export const maxDuration = 30;

/**
 * POST /api/admin/venue-map — admin only.
 *   { link: "<Google Maps / OpenStreetMap link, or 'lat, lng'>" }
 *   { address: "Federal Palace Hotel, Victoria Island" }  (looked up on OpenStreetMap)
 * → { lat, lng, mapUrl }: the venue's position and its map picture, made once
 * from OpenStreetMap tiles and stored in Firebase Storage. The admin form
 * saves these on the event.
 */
export async function POST(req: NextRequest) {
  if (!(await getAdminEmail(req))) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });

  let body: { link?: unknown; address?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const link = typeof body.link === "string" ? body.link.trim().slice(0, 2000) : "";
  const address = typeof body.address === "string" ? body.address.trim().slice(0, 300) : "";
  if (!link && !address) return NextResponse.json({ error: "Paste a map link or type the address first." }, { status: 400 });

  let pos: LatLng | null = null;
  try {
    if (link) {
      pos = parseMapPosition(isShortMapLink(link) ? await expandShortLink(link) : link);
      if (!pos) {
        return NextResponse.json(
          {
            error:
              "We couldn't find the spot in that link. In Google Maps, right-click the venue's pin, click the numbers at the top to copy them, and paste them here.",
          },
          { status: 422 },
        );
      }
    } else {
      pos = await findAddress(address);
      if (!pos) {
        return NextResponse.json(
          { error: "We couldn't find that address on the map. Try adding the area and city, or paste a Google Maps link instead." },
          { status: 422 },
        );
      }
    }
  } catch (err) {
    console.error("[venue-map] lookup failed:", err);
    return NextResponse.json({ error: "We couldn't look that up just now. Please try again." }, { status: 502 });
  }

  try {
    return NextResponse.json(await createVenueLocation(pos));
  } catch (err) {
    console.error("[venue-map] making the map failed:", err);
    return NextResponse.json({ error: "We found the spot but couldn't make the map picture. Please try again." }, { status: 502 });
  }
}
