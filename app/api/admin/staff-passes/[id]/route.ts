import { NextRequest, NextResponse } from "next/server";
import { getAdminEmail } from "@/lib/session";
import { getStaffPassDetails, newStaffPassLink, updateStaffPassOffer, withLink } from "@/lib/staffPasses";

type Ctx = { params: Promise<{ id: string }> };

const siteUrl = (req: NextRequest) => process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "") || req.nextUrl.origin;

/** GET /api/admin/staff-passes/:id — the offer, the passes bought and any payments awaiting review. Admin-only. */
export async function GET(req: NextRequest, { params }: Ctx) {
  if (!(await getAdminEmail(req))) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  const { id } = await params;
  try {
    const found = await getStaffPassDetails(id);
    if (!found) return NextResponse.json({ error: "Those staff passes no longer exist." }, { status: 404 });
    return NextResponse.json({ ...found, offer: withLink(found.offer, siteUrl(req)) }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[admin/staff-passes/:id GET]", err);
    return NextResponse.json({ error: "Couldn't load the passes bought. Please try again." }, { status: 500 });
  }
}

/**
 * PATCH /api/admin/staff-passes/:id — { priceNaira?, limit?, payer?, active? }
 * to edit or pause / resume, or { newLink: true } to replace the link (the old
 * one stops working). Admin-only.
 */
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const admin = await getAdminEmail(req);
  if (!admin) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  const { id } = await params;
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  try {
    const offer =
      body.newLink === true
        ? await newStaffPassLink(id, admin)
        : await updateStaffPassOffer(id, { priceNaira: body.priceNaira, limit: body.limit, payer: body.payer, active: body.active }, admin);
    return NextResponse.json({ offer: withLink(offer, siteUrl(req)) });
  } catch (err) {
    console.error("[admin/staff-passes/:id PATCH]", err);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Couldn't save the change." }, { status: 400 });
  }
}
