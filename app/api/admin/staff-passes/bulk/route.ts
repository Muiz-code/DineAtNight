import { NextRequest, NextResponse } from "next/server";
import { getAdminEmail } from "@/lib/session";
import {
  bulkCreateStaffPassOffers,
  recordLinksEmailed,
  staffPassPreviewDetails,
  withLink,
  type BulkOfferResult,
} from "@/lib/staffPasses";
import { offerSettingsProblem, DEFAULT_STAFF_PASS_PRICE, type StaffPassPayer } from "@/lib/staffPassRules";
import { getSiteEmailFields } from "@/lib/emailTemplates";
import { renderStaffPassLinkEmail, sendStaffPassLinkEmails } from "@/lib/resend";
import { resendLeftToday } from "@/lib/emailQuota";
import { VALID_EMAIL, siteUrlFor, staffPassLinkEmailData } from "@/lib/staffPassEmail";

export const maxDuration = 60;

/**
 * Emails a bulk send leaves unused today, so ticket emails (which share
 * Resend's daily limit) still go out.
 */
const KEEP_FOR_TICKETS = 20;

const emailsAllowed = async () => Math.max(0, (await resendLeftToday()) - KEEP_FOR_TICKETS);

/** GET /api/admin/staff-passes/bulk — how many link emails can go today. Admin-only. */
export async function GET(req: NextRequest) {
  if (!(await getAdminEmail(req))) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  try {
    return NextResponse.json({ emailsLeft: await emailsAllowed(), keptForTickets: KEEP_FOR_TICKETS }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[admin/staff-passes/bulk GET]", err);
    return NextResponse.json({ error: "Couldn't check today's email allowance." }, { status: 500 });
  }
}

export type BulkRow = {
  vendorId: string;
  brandName: string;
  outcome: BulkOfferResult["outcome"];
  /** Created / existing: the link and whether this run emailed it */
  url?: string;
  emailed?: boolean;
  /** Why it wasn't created or emailed, in plain words */
  note?: string;
};

/**
 * POST /api/admin/staff-passes/bulk — Admin-only.
 *   { preview: true, vendorId, eventId, priceNaira, limit, payer }
 *       → { to, subject, html }: that vendor's email as it would go (nothing created).
 *   { eventId, vendorIds, priceNaira, limit, payer, sendEmail }
 *       → staff passes for each vendor, each with its own private link, and
 *         (sendEmail) each link emailed. A vendor who already has passes for
 *         the event keeps theirs; their link is emailed only if it never was.
 */
export async function POST(req: NextRequest) {
  const admin = await getAdminEmail(req);
  if (!admin) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const site = siteUrlFor(req.nextUrl.origin);

  if (body.preview === true) {
    try {
      const priceNaira = body.priceNaira === undefined || body.priceNaira === "" ? DEFAULT_STAFF_PASS_PRICE : Number(body.priceNaira);
      const problem = offerSettingsProblem({ priceNaira, limit: body.limit ?? "", payer: body.payer ?? "" });
      if (problem) return NextResponse.json({ error: problem }, { status: 400 });
      const d = await staffPassPreviewDetails(body.vendorId, body.eventId);
      if (!d) return NextResponse.json({ error: "Choose an event and at least one vendor." }, { status: 400 });
      const { email, ...data } = staffPassLinkEmailData(
        { ...d, priceNaira, limit: Number(body.limit), payer: body.payer as StaffPassPayer },
        site,
      );
      const fields = await getSiteEmailFields("vendor_staff_pass_link");
      const { subject, html } = renderStaffPassLinkEmail(data, fields, { url: `${site}/unsubscribe`, transactional: true });
      return NextResponse.json({ to: email, subject, html });
    } catch (err) {
      console.error("[admin/staff-passes/bulk preview]", err);
      return NextResponse.json({ error: "The preview couldn't be loaded. Please try again." }, { status: 500 });
    }
  }

  let bulk: Awaited<ReturnType<typeof bulkCreateStaffPassOffers>>;
  try {
    bulk = await bulkCreateStaffPassOffers(body, admin);
  } catch (err) {
    console.error("[admin/staff-passes/bulk POST]", err);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Couldn't create the staff passes. Please try again." }, { status: 400 });
  }

  const rows: BulkRow[] = bulk.results.map((r) =>
    r.outcome === "skipped"
      ? { vendorId: r.vendorId, brandName: r.brandName, outcome: r.outcome, note: r.reason }
      : { vendorId: r.vendorId, brandName: r.brandName, outcome: r.outcome, url: withLink(r.offer, site).url, emailed: false },
  );

  // Who gets an email: every new link, and existing links never emailed
  let emailsLeftAfter: number | null = null;
  if (body.sendEmail === true) {
    const due: { row: BulkRow; offerId: string; data: ReturnType<typeof staffPassLinkEmailData> }[] = [];
    bulk.results.forEach((r, i) => {
      if (r.outcome === "skipped") return;
      if (r.outcome === "existing" && r.offer.lastEmailedAt) return void (rows[i].note = "Already emailed before");
      if (!VALID_EMAIL.test(r.email)) return void (rows[i].note = "No valid email on their application");
      due.push({
        row: rows[i],
        offerId: r.offer.id,
        data: staffPassLinkEmailData(
          {
            ownerName: r.ownerName,
            brandName: r.brandName,
            email: r.email,
            eventTitle: bulk.eventTitle,
            eventDateMs: bulk.eventDateMs,
            venue: bulk.venue,
            priceNaira: r.offer.priceNaira,
            limit: r.offer.limit,
            payer: r.offer.payer,
            token: r.offer.token,
          },
          site,
        ),
      });
    });

    let allowed = 0;
    try {
      allowed = await emailsAllowed();
    } catch (err) {
      console.error("[admin/staff-passes/bulk] allowance check failed:", err);
    }
    const now = due.slice(0, allowed);
    due.slice(allowed).forEach((d) => (d.row.note = "Not emailed: today's email limit reached"));
    const delivered = now.length ? await sendStaffPassLinkEmails(now.map((d) => d.data)) : [];
    const sentTo: Record<string, string> = {};
    now.forEach((d, i) => {
      if (delivered[i]) {
        d.row.emailed = true;
        sentTo[d.offerId] = d.data.email;
      } else {
        d.row.note = "The email didn't go. Try again from Staff passes → Email";
      }
    });
    await recordLinksEmailed(sentTo).catch((err) => console.error("[admin/staff-passes/bulk] record emailed failed:", err));
    emailsLeftAfter = Math.max(0, allowed - Object.keys(sentTo).length);
  }

  return NextResponse.json({
    eventTitle: bulk.eventTitle,
    rows,
    created: rows.filter((r) => r.outcome === "created").length,
    existing: rows.filter((r) => r.outcome === "existing").length,
    skipped: rows.filter((r) => r.outcome === "skipped").length,
    emailed: rows.filter((r) => r.emailed).length,
    emailsLeft: emailsLeftAfter,
  });
}
