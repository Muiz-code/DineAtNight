import { NextRequest, NextResponse } from "next/server";
import { getAdminEmail } from "@/lib/session";
import { createStaffPassOffer, listStaffPassOffers, withLink } from "@/lib/staffPasses";

/** The public site address the vendor's link starts with. */
const siteUrl = (req: NextRequest) => process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "") || req.nextUrl.origin;

/** GET /api/admin/staff-passes?vendorId=… — a vendor's staff-pass offers (or all). Admin-only. */
export async function GET(req: NextRequest) {
  if (!(await getAdminEmail(req))) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  const vendorId = req.nextUrl.searchParams.get("vendorId") ?? undefined;
  if (vendorId !== undefined && !/^[A-Za-z0-9_-]{1,200}$/.test(vendorId)) {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  try {
    const offers = await listStaffPassOffers(vendorId);
    return NextResponse.json({ offers: offers.map((o) => withLink(o, siteUrl(req))) }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[admin/staff-passes GET]", err);
    return NextResponse.json({ error: "Couldn't load staff passes. Please refresh." }, { status: 500 });
  }
}

/** POST /api/admin/staff-passes — { vendorId, eventId, priceNaira, limit, payer }. Admin-only. */
export async function POST(req: NextRequest) {
  const admin = await getAdminEmail(req);
  if (!admin) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  try {
    const offer = await createStaffPassOffer(body, admin);
    return NextResponse.json({ offer: withLink(offer, siteUrl(req)) });
  } catch (err) {
    console.error("[admin/staff-passes POST]", err);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Couldn't create the staff passes." }, { status: 400 });
  }
}
