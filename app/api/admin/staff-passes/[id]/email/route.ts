import { NextRequest, NextResponse } from "next/server";
import { getAdminEmail } from "@/lib/session";
import { recordLinkEmailed, staffPassEmailDetails } from "@/lib/staffPasses";
import { staffPassPath } from "@/lib/staffPassRules";
import { formatOrdinalDate, sendStaffPassLinkEmail } from "@/lib/resend";

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/admin/staff-passes/:id/email — emails the vendor their private
 * staff-pass link, using the "Staff pass link" wording from Email Templates.
 * Goes to the email on the vendor's application. Admin-only.
 */
export async function POST(req: NextRequest, { params }: Ctx) {
  if (!(await getAdminEmail(req))) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  const { id } = await params;
  try {
    const d = await staffPassEmailDetails(id);
    if (!d) return NextResponse.json({ error: "Those staff passes no longer exist." }, { status: 404 });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email)) {
      return NextResponse.json({ error: "This vendor has no valid email address. Edit the vendor to add one." }, { status: 400 });
    }
    const site = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "") || req.nextUrl.origin;
    const sent = await sendStaffPassLinkEmail({
      ownerName: d.ownerName,
      brandName: d.brandName,
      email: d.email,
      eventTitle: d.eventTitle,
      eventDateLabel: d.eventDateMs ? formatOrdinalDate(new Date(d.eventDateMs).toISOString()) : "",
      venue: d.venue,
      priceNaira: d.offer.priceNaira,
      passes: d.offer.limit,
      payer: d.offer.payer,
      link: site + staffPassPath(d.offer.token),
    });
    if (!sent) return NextResponse.json({ error: "The email couldn't be sent. Please try again." }, { status: 502 });
    await recordLinkEmailed(id, d.email).catch((err) => console.error("[admin/staff-passes/:id/email] record failed:", err));
    return NextResponse.json({ ok: true, sentTo: d.email });
  } catch (err) {
    console.error("[admin/staff-passes/:id/email]", err);
    return NextResponse.json({ error: "The email couldn't be sent. Please try again." }, { status: 500 });
  }
}
