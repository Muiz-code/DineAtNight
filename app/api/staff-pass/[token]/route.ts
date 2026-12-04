import { NextRequest, NextResponse } from "next/server";
import { checkRateLimit, clientIp } from "@/lib/rateLimit";
import { CHECKOUT_RATE_LIMIT, RATE_LIMIT_WINDOW_MS, STAFF_PASS_VIEW_RATE_LIMIT } from "@/lib/constants";
import { createPendingStaffPassOrder, getStaffPassPublicView, quoteStaffPassOrder } from "@/lib/staffPasses";
import { MAX_STAFF_PER_ORDER, STAFF_PASS_METADATA_KIND, isStaffPassToken, parseStaffList } from "@/lib/staffPassRules";

/**
 * A vendor's private staff-pass link (/staff-pass/<token>). No login: the
 * token is the secret. See lib/staffPasses.ts.
 *
 *   GET  — what the page shows (brand, event, price, passes left, who pays)
 *   POST — { staff: [{ name, email }], payerName?, payerEmail?, termsAccepted }
 *          holds the passes and returns a Paystack checkout URL. The price comes
 *          from the offer; coupons don't apply.
 */

type Ctx = { params: Promise<{ token: string }> };

const INVALID_LINK =
  "This link isn't valid. It may have been replaced with a new one. Ask the vendor or Dine At Night for the current link.";
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function GET(req: NextRequest, { params }: Ctx) {
  if (!(await checkRateLimit(`staffpass-view:${clientIp(req)}`, STAFF_PASS_VIEW_RATE_LIMIT, RATE_LIMIT_WINDOW_MS))) {
    return NextResponse.json({ error: "Too many requests. Please try again later." }, { status: 429 });
  }
  const { token } = await params;
  if (!isStaffPassToken(token)) return NextResponse.json({ error: INVALID_LINK }, { status: 404 });
  try {
    const view = await getStaffPassPublicView(token);
    if (!view) return NextResponse.json({ error: INVALID_LINK }, { status: 404 });
    return NextResponse.json(view, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[staff-pass GET]", err);
    return NextResponse.json({ error: "Couldn't load this page. Please refresh in a moment." }, { status: 500 });
  }
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const PAYSTACK_SECRET = process.env.PAYSTACK_SECRET_KEY;
  if (!PAYSTACK_SECRET) {
    console.error("[staff-pass POST] PAYSTACK_SECRET_KEY is not set");
    return NextResponse.json({ error: "Payments are temporarily unavailable. Please try again shortly." }, { status: 500 });
  }
  if (!(await checkRateLimit(`staffpass-checkout:${clientIp(req)}`, CHECKOUT_RATE_LIMIT, RATE_LIMIT_WINDOW_MS))) {
    return NextResponse.json({ error: "Too many requests. Please try again later." }, { status: 429 });
  }
  const { token } = await params;
  if (!isStaffPassToken(token)) return NextResponse.json({ error: INVALID_LINK }, { status: 404 });
  const APP_URL = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "") || req.nextUrl.origin;

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  if (body.termsAccepted !== true) {
    return NextResponse.json({ error: "Please agree to the Ticket Terms and Refund Policy to continue." }, { status: 400 });
  }
  const staff = parseStaffList(body.staff, MAX_STAFF_PER_ORDER);
  if (typeof staff === "string") return NextResponse.json({ error: staff }, { status: 400 });

  // ── Price, limit and link come from the offer, never from the browser ──
  let quote;
  try {
    quote = await quoteStaffPassOrder(token, staff.length);
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : INVALID_LINK }, { status: 409 });
  }

  // Each staff member pays: they are the payer. Vendor pays: whoever is paying gives their own details.
  let payerName = staff[0].name;
  let payerEmail = staff[0].email;
  if (quote.payer === "vendor") {
    payerName = typeof body.payerName === "string" ? body.payerName.trim().replace(/\s+/g, " ").slice(0, 100) : "";
    payerEmail = typeof body.payerEmail === "string" ? body.payerEmail.trim().toLowerCase() : "";
    if (payerName.length < 2) return NextResponse.json({ error: "Add your name (the person paying)." }, { status: 400 });
    if (!EMAIL_RE.test(payerEmail) || payerEmail.length > 200) {
      return NextResponse.json({ error: "Add a valid email for the payment receipt." }, { status: 400 });
    }
  }

  try {
    const paystackRes = await fetch("https://api.paystack.co/transaction/initialize", {
      method: "POST",
      headers: { Authorization: `Bearer ${PAYSTACK_SECRET}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        email: payerEmail,
        amount: quote.amountKobo,
        currency: "NGN",
        callback_url: `${APP_URL}/staff-pass/${token}`,
        metadata: {
          kind: STAFF_PASS_METADATA_KIND,
          offerId: quote.offerId,
          brandName: quote.brandName.slice(0, 100),
          eventTitle: quote.eventTitle.slice(0, 200),
          name: payerName,
          quantity: staff.length,
        },
      }),
    });
    const paystackData = await paystackRes.json().catch(() => null);
    if (!paystackData?.status) {
      console.error("[staff-pass POST] Paystack rejected:", paystackData?.message);
      return NextResponse.json({ error: "Payment provider error. Please try again." }, { status: 502 });
    }
    const { reference, authorization_url } = paystackData.data;

    // Hold the passes (15 minutes) and save the order before redirecting
    try {
      await createPendingStaffPassOrder({
        token,
        offerId: quote.offerId,
        reference,
        payerName,
        payerEmail,
        staff,
        amountKobo: quote.amountKobo,
      });
    } catch (err) {
      return NextResponse.json({ error: err instanceof Error ? err.message : "These passes are no longer available." }, { status: 409 });
    }
    return NextResponse.json({ authorization_url, reference });
  } catch (err) {
    console.error("[staff-pass POST]", err);
    return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }
}
