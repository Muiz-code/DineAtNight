import { NextRequest, NextResponse } from "next/server";
import { getAdminEmail } from "@/lib/session";
import { recordLinkEmailed, staffPassEmailDetails } from "@/lib/staffPasses";
import { getSiteEmailFields } from "@/lib/emailTemplates";
import { renderStaffPassLinkEmail, sendStaffPassLinkEmail } from "@/lib/resend";
import { VALID_EMAIL, siteUrlFor, staffPassLinkEmailData } from "@/lib/staffPassEmail";

type Ctx = { params: Promise<{ id: string }> };

/** This vendor's link email details, or null when the offer is gone. */
async function emailFor(req: NextRequest, id: string) {
  const d = await staffPassEmailDetails(id);
  if (!d) return null;
  const site = siteUrlFor(req.nextUrl.origin);
  return { site, data: staffPassLinkEmailData({ ...d.offer, ...d }, site) };
}

const gone = () => NextResponse.json({ error: "Those staff passes no longer exist." }, { status: 404 });

/**
 * GET /api/admin/staff-passes/:id/email — the vendor's link email exactly as
 * it would be sent (to, subject, HTML), for the preview before sending.
 * Renders only; never sends. Admin-only.
 */
export async function GET(req: NextRequest, { params }: Ctx) {
  if (!(await getAdminEmail(req))) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  const { id } = await params;
  try {
    const r = await emailFor(req, id);
    if (!r) return gone();
    const { email, ...data } = r.data;
    // Like the Email Templates preview: the plain /unsubscribe page, not the vendor's own link
    const unsubscribe = { url: `${r.site}/unsubscribe`, transactional: true };
    const fields = await getSiteEmailFields("vendor_staff_pass_link");
    const { subject, html } = renderStaffPassLinkEmail(data, fields, unsubscribe);
    return NextResponse.json({ to: email, validTo: VALID_EMAIL.test(email), subject, html });
  } catch (err) {
    console.error("[admin/staff-passes/:id/email] preview", err);
    return NextResponse.json({ error: "The preview couldn't be loaded. Please try again." }, { status: 500 });
  }
}

/**
 * POST /api/admin/staff-passes/:id/email — emails the vendor their private
 * staff-pass link, using the "Staff pass link" wording from Email Templates.
 * Goes to the email on the vendor's application. Admin-only.
 */
export async function POST(req: NextRequest, { params }: Ctx) {
  if (!(await getAdminEmail(req))) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  const { id } = await params;
  try {
    const r = await emailFor(req, id);
    if (!r) return gone();
    if (!VALID_EMAIL.test(r.data.email)) {
      return NextResponse.json({ error: "This vendor has no valid email address. Edit the vendor to add one." }, { status: 400 });
    }
    const sent = await sendStaffPassLinkEmail(r.data);
    if (!sent) return NextResponse.json({ error: "The email couldn't be sent. Please try again." }, { status: 502 });
    await recordLinkEmailed(id, r.data.email).catch((err) => console.error("[admin/staff-passes/:id/email] record failed:", err));
    return NextResponse.json({ ok: true, sentTo: r.data.email });
  } catch (err) {
    console.error("[admin/staff-passes/:id/email]", err);
    return NextResponse.json({ error: "The email couldn't be sent. Please try again." }, { status: 500 });
  }
}
