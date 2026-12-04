import { NextRequest, NextResponse, after } from "next/server";
import { fetchPaystackTransaction, isValidReference } from "@/lib/payments";
import { getStaffPassOrder, markStaffPassOrderPaid } from "@/lib/staffPasses";
import { deliverStaffPassOrder } from "@/lib/ticketDelivery";

/**
 * GET /api/staff-pass/verify?reference=… — Paystack sends the payer back to
 * their staff-pass link with the reference; the page calls this. Checks the
 * payment with Paystack, issues the passes (once, whichever of this or the
 * webhook gets there first) and lists them.
 */
export async function GET(req: NextRequest) {
  const reference = req.nextUrl.searchParams.get("reference");
  if (!isValidReference(reference)) {
    return NextResponse.json({ error: "Invalid payment reference." }, { status: 400 });
  }
  const order = await getStaffPassOrder(reference).catch((err) => {
    console.error("[staff-pass/verify] order read failed:", reference, err);
    return null;
  });
  if (!order) {
    return NextResponse.json({ error: "We couldn't find this payment. Contact Dine At Night with your reference." }, { status: 404 });
  }

  if (order.status === "pending") {
    let tx;
    try {
      tx = await fetchPaystackTransaction(reference);
    } catch (err) {
      console.error("[staff-pass/verify] Paystack fetch failed:", err);
      return NextResponse.json({ error: "Could not reach Paystack. Please refresh in a moment." }, { status: 502 });
    }
    if (!tx || tx.status !== "success") {
      console.warn(`[staff-pass/verify] ${reference}: Paystack status ${tx?.status ?? "unknown"}`);
      return NextResponse.json({ error: "This payment hasn't gone through. No passes were issued." }, { status: 400 });
    }
    try {
      if (await markStaffPassOrderPaid(reference, tx.amount)) after(() => deliverStaffPassOrder(reference));
    } catch (err) {
      console.error("[staff-pass/verify] markStaffPassOrderPaid failed:", reference, err);
      return NextResponse.json(
        { error: "We couldn't confirm these passes. Please contact Dine At Night with your payment reference." },
        { status: 500 },
      );
    }
  }

  const done = await getStaffPassOrder(reference).catch(() => null);
  if (done?.status === "review") {
    return NextResponse.json(
      {
        error: `Payment received, but the vendor's staff passes ran out before it arrived, so no passes were issued. Dine At Night will review and refund it. Reference ${reference}`,
        paymentReview: true,
      },
      { status: 409 },
    );
  }
  if (done?.status !== "paid") {
    return NextResponse.json({ error: "We couldn't confirm these passes. Please refresh in a moment." }, { status: 500 });
  }
  const refs = done.ticketReferences ?? [];
  return NextResponse.json({
    ok: true,
    brandName: done.brandName,
    eventTitle: done.eventTitle,
    payer: done.payer,
    amountKobo: done.amountKobo,
    passes: done.staff.map((s, i) => ({ name: s.name, email: s.email, reference: refs[i] })),
  });
}
