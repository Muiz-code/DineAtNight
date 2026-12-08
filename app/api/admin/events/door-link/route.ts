import { NextRequest, NextResponse } from "next/server";
import { getAdminEmail } from "@/lib/session";
import { doorCode } from "@/lib/doorSales";

/**
 * GET /api/admin/events/door-link?eventId=… → { url }
 * The link behind an event's door QR poster (lib/doorSales.ts). Admin-only:
 * the code in it unlocks door prices once door sales are switched on.
 */
export async function GET(req: NextRequest) {
  if (!(await getAdminEmail(req))) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  const eventId = req.nextUrl.searchParams.get("eventId");
  if (!eventId || eventId.includes("/") || eventId.length > 150) {
    return NextResponse.json({ error: "Invalid event." }, { status: 400 });
  }
  try {
    const base = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "") || req.nextUrl.origin;
    const url = `${base}/event?buy=${encodeURIComponent(eventId)}&door=${doorCode(eventId)}`;
    return NextResponse.json({ url }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[door-link]", err);
    return NextResponse.json({ error: "The door link couldn't be made. Please try again." }, { status: 500 });
  }
}
