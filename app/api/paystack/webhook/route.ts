import { NextRequest, NextResponse, after } from "next/server";
import crypto from "crypto";
import { isValidReference, markMerchOrderPaid, markTicketPaid } from "@/lib/payments";
import { STAFF_PASS_METADATA_KIND } from "@/lib/staffPassRules";
import { deliverPaidTicket, deliverStaffPassOrder } from "@/lib/ticketDelivery";
import { markStaffPassOrderPaid } from "@/lib/staffPasses";
import { cancelRefundedPayment } from "@/lib/refunds";
import { disputeReference, isDisputeEvent, recordPaymentDispute } from "@/lib/disputes";

/**
 * Paystack webhook — the authoritative payment confirmation channel.
 * Configure in Paystack Dashboard → Settings → API Keys & Webhooks:
 *   https://<your-domain>/api/paystack/webhook
 *
 * charge.success   → marks the ticket / staff passes / shop order paid
 * refund.processed → a full refund cancels what the payment bought (lib/refunds.ts)
 * charge.dispute.* → a card dispute flags the payment's tickets; the gate refuses them (lib/disputes.ts)
 */
export async function POST(req: NextRequest) {
  const SECRET = process.env.PAYSTACK_SECRET_KEY;
  if (!SECRET) {
    return NextResponse.json({ error: "Server misconfiguration" }, { status: 500 });
  }

  const body = await req.text();
  const signature = Buffer.from(req.headers.get("x-paystack-signature") ?? "");
  const expected = Buffer.from(crypto.createHmac("sha512", SECRET).update(body).digest("hex"));

  if (signature.length !== expected.length || !crypto.timingSafeEqual(expected, signature)) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  const event = JSON.parse(body);

  if (event.event === "refund.processed") {
    const ref = event.data?.transaction_reference ?? event.data?.transaction?.reference;
    const refunded = Number(event.data?.amount);
    if (!isValidReference(ref) || !Number.isFinite(refunded) || refunded <= 0) {
      console.warn("[webhook] refund.processed with invalid reference/amount:", ref);
      return NextResponse.json({ received: true });
    }
    try {
      const result = await cancelRefundedPayment(ref, refunded, "Paystack refund");
      if (result.outcome === "not_found") console.warn("[webhook] refund for a payment the site doesn't have:", ref);
    } catch (err) {
      console.error("[webhook] failed to cancel refunded payment:", ref, err);
      return NextResponse.json({ error: "Processing failed" }, { status: 500 });
    }
    return NextResponse.json({ received: true });
  }

  // A buyer disputed a card payment with their bank: flag its tickets for the gate
  if (isDisputeEvent(event.event)) {
    const ref = disputeReference(event.data);
    if (!isValidReference(ref)) {
      console.warn("[webhook] dispute event without a valid payment reference:", event.event);
      return NextResponse.json({ received: true });
    }
    try {
      const result = await recordPaymentDispute(ref, event.event, event.data);
      if (result.outcome === "not_found") console.warn("[webhook] dispute on a payment the site doesn't have:", ref);
    } catch (err) {
      console.error("[webhook] failed to record dispute:", ref, err);
      return NextResponse.json({ error: "Processing failed" }, { status: 500 });
    }
    return NextResponse.json({ received: true });
  }

  if (event.event !== "charge.success") {
    return NextResponse.json({ received: true });
  }

  const { reference, amount, metadata } = event.data ?? {};
  if (!isValidReference(reference) || typeof amount !== "number") {
    console.warn("[webhook] charge.success with invalid reference/amount:", reference);
    return NextResponse.json({ received: true });
  }

  try {
    // Vendor staff passes carry kind "vendor_staff_pass"; ticket payments carry eventId; merch payments carry items
    if (metadata?.kind === STAFF_PASS_METADATA_KIND) {
      if (await markStaffPassOrderPaid(reference, amount)) {
        // Each staff member's pass email + check-in, once
        after(() => deliverStaffPassOrder(reference));
      }
    } else if (metadata?.eventId) {
      if (await markTicketPaid(reference, amount)) {
        // Emails + check-in, once, after responding to Paystack. The webhook often
        // beats the customer's redirect to /tickets/verify, so it must send them too.
        after(() => deliverPaidTicket(reference));
      }
    } else if (metadata?.items) {
      await markMerchOrderPaid(reference, amount);
    } else {
      console.warn("[webhook] charge.success with unrecognised metadata shape:", reference);
    }
  } catch (err) {
    // Return 500 so Paystack retries (transient Firestore errors)
    console.error("[webhook] failed to mark paid:", reference, err);
    return NextResponse.json({ error: "Processing failed" }, { status: 500 });
  }

  return NextResponse.json({ received: true });
}
