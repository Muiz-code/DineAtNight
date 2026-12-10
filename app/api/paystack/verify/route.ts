import { NextRequest, NextResponse, after } from "next/server";
import { fetchPaystackTransaction, getTicket, isValidReference, markTicketPaid } from "@/lib/payments";
import { deliverPaidTicket } from "@/lib/ticketDelivery";
import { isHiddenEvent } from "@/lib/checkin";

export async function GET(req: NextRequest) {
  const reference = req.nextUrl.searchParams.get("reference");
  if (!isValidReference(reference)) {
    return NextResponse.json({ error: "Invalid payment reference" }, { status: 400 });
  }

  // ── Step 1: Verify with Paystack ──────────────────────────────────────
  let tx;
  try {
    tx = await fetchPaystackTransaction(reference);
  } catch (err) {
    console.error("[verify] Paystack fetch failed:", err);
    return NextResponse.json({ error: "Could not reach Paystack. Please refresh in a moment." }, { status: 502 });
  }
  if (!tx || tx.status !== "success") {
    return NextResponse.json(
      { error: `Payment not successful. Paystack status: ${tx?.status ?? "unknown"}` },
      { status: 400 }
    );
  }

  // ── Step 2: Mark ticket paid (idempotent transaction, amount-checked) ──
  let newlyPaid: boolean;
  try {
    newlyPaid = await markTicketPaid(reference, tx.amount);
  } catch (err) {
    console.error("[verify] markTicketPaid failed:", reference, err);
    return NextResponse.json(
      { error: "We couldn't confirm this ticket. Please contact support with your reference." },
      { status: 500 }
    );
  }

  // ── Step 3: Return ticket data; send confirmation email once ────────────
  const ticket = await getTicket(reference).catch(() => null);
  if (!ticket) return NextResponse.json({ ok: true, ticket: null });

  if (ticket.paymentReview) {
    return NextResponse.json({ error: "Payment received, but this ticket allocation is full. Your payment is awaiting admin review/refund; no entry ticket has been issued. Contact support with reference " + reference, paymentReview: true }, { status: 409 });
  }

  if (newlyPaid) {
    // Emails (buyer + any guests) and check-in, once, after the response is sent
    after(() => deliverPaidTicket(reference));
  }

  // A hidden test event's sale is kept out of the Meta Pixel (app/tickets/verify)
  const test = await isHiddenEvent(ticket.eventId).catch(() => false);

  return NextResponse.json({
    ok: true,
    ...(test ? { test: true } : {}),
    ticket: {
      reference,
      eventTitle: ticket.eventTitle,
      name: ticket.name,
      quantity: ticket.quantity,
      // Whole order size — `quantity` is 1 on a split order's buyer ticket
      orderQuantity: ticket.orderQuantity ?? ticket.quantity,
      amount: ticket.amount,
      guests: ticket.guests?.map((g) => g.name) ?? [],
      status: ticket.status === "pending" ? "paid" : ticket.status,
    },
  });
}
