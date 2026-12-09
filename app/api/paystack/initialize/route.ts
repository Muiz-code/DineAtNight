import { NextRequest, NextResponse, after } from "next/server";
import { createPendingTicket, issueFreeTicket, parseGuests, quoteTicket, quoteTicketCoupon } from "@/lib/payments";
import { deliverPaidTicket } from "@/lib/ticketDelivery";
import { isDoorCode } from "@/lib/doorSales";
import { checkRateLimit, clientIp } from "@/lib/rateLimit";
import { allowedAgeRanges, hasAgeLimit } from "@/lib/ageLimits";
import {
  MIN_TICKET_QUANTITY,
  MAX_TICKET_QUANTITY,
  CHECKOUT_RATE_LIMIT,
  RATE_LIMIT_WINDOW_MS,
  TICKET_AGE_RANGES,
  type TicketAgeRange,
} from "@/lib/constants";

export async function POST(req: NextRequest) {
  const PAYSTACK_SECRET = process.env.PAYSTACK_SECRET_KEY;
  if (!PAYSTACK_SECRET) {
    console.error("[paystack/initialize] PAYSTACK_SECRET_KEY is not set");
    return NextResponse.json({ error: "Ticket sales are temporarily unavailable. Please try again shortly." }, { status: 500 });
  }
  if (!(await checkRateLimit(`checkout:${clientIp(req)}`, CHECKOUT_RATE_LIMIT, RATE_LIMIT_WINDOW_MS))) {
    return NextResponse.json({ error: "Too many requests. Try again later." }, { status: 429 });
  }
  const APP_URL = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "") || req.nextUrl.origin;

  try {
    const body = await req.json();
    const { eventId, name, email, phone, quantity, ticketType, ageRange, ageConfirmed, termsAccepted, marketingConsent } = body;

    // ── Input validation ───────────────────────────────────────────────────
    if (!eventId || typeof eventId !== "string" || eventId.includes("/")) {
      return NextResponse.json({ error: "Invalid eventId" }, { status: 400 });
    }
    if (!name || typeof name !== "string" || name.trim().length < 2) {
      return NextResponse.json({ error: "Invalid name" }, { status: 400 });
    }
    if (!email || typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json({ error: "Invalid email" }, { status: 400 });
    }
    if (termsAccepted !== true) {
      return NextResponse.json({ error: "Please agree to the Ticket Terms and Refund Policy to continue" }, { status: 400 });
    }
    if (!TICKET_AGE_RANGES.includes(ageRange as TicketAgeRange)) {
      return NextResponse.json({ error: "Please select your age range" }, { status: 400 });
    }
    const qty = Number(quantity);
    if (!Number.isInteger(qty) || qty < MIN_TICKET_QUANTITY || qty > MAX_TICKET_QUANTITY) {
      return NextResponse.json({ error: `Quantity must be between ${MIN_TICKET_QUANTITY} and ${MAX_TICKET_QUANTITY}` }, { status: 400 });
    }

    // ── Price and availability come from Firestore, never from the client ──
    // Door QR (lib/doorSales.ts): the door price applies only with a valid code while door sales are on
    const viaDoor = isDoorCode(eventId, body.doorCode);
    let quote;
    try {
      quote = await quoteTicket(eventId, qty, typeof ticketType === "string" ? ticketType : undefined, viaDoor);
    } catch (err) {
      return NextResponse.json({ error: err instanceof Error ? err.message : "Invalid ticket request" }, { status: 400 });
    }
    // ── The event's age limit, if any ──
    const limited = hasAgeLimit(quote);
    if (limited && ageConfirmed !== true) {
      return NextResponse.json({ error: "Please confirm the event's age limit" }, { status: 400 });
    }
    if (!allowedAgeRanges(quote).includes(ageRange)) {
      return NextResponse.json({ error: "This event isn't open to your age range" }, { status: 400 });
    }
    // ──────────────────────────────────────────────────────────────────────

    // ── "Send tickets to different emails": one guest per extra ticket ──
    let guests: { name: string; email: string }[] = [];
    if (body.splitTickets === true && qty > 1) {
      const parsed = parseGuests(body.guests, qty);
      if (typeof parsed === "string") return NextResponse.json({ error: parsed }, { status: 400 });
      guests = parsed;
    }

    const cleanName = name.trim().slice(0, 100);
    const cleanPhone = phone ? String(phone).slice(0, 20) : "";

    // ── Coupon code: takes its percentage off ONE ticket (lib/coupons.ts) ──
    const couponCode = typeof body.couponCode === "string" && body.couponCode.trim() ? body.couponCode.trim() : undefined;
    let amountKobo = Math.round(quote.unitPrice * qty * 100); // Paystack uses kobo
    if (couponCode) {
      try {
        amountKobo = (await quoteTicketCoupon(eventId, qty, quote.ticketType, couponCode, viaDoor)).amountKobo;
      } catch (err) {
        return NextResponse.json({ error: err instanceof Error ? err.message : "That code can't be used." }, { status: 400 });
      }
    }

    // Whole order free (e.g. 1 ticket, 100% off): no Paystack — issue it now.
    // The transaction re-checks stock and the code, so a code's last use can't go twice.
    if (couponCode && amountKobo === 0) {
      let reference: string;
      try {
        reference = await issueFreeTicket(
          {
            eventId,
            eventTitle: quote.eventTitle.slice(0, 200),
            name: cleanName,
            email,
            phone: cleanPhone,
            ageRange,
            ...(limited ? { ageConfirmed: true } : {}),
            termsAccepted: true,
            marketingConsent: marketingConsent === true,
            quantity: qty,
            ...(quote.ticketType ? { ticketType: quote.ticketType } : {}),
            ...(quote.atGate ? { soldAtGate: true } : {}),
          },
          couponCode,
        );
      } catch (err) {
        return NextResponse.json({ error: err instanceof Error ? err.message : "We couldn't issue your ticket. Please try again." }, { status: 409 });
      }
      after(() => deliverPaidTicket(reference)); // email + check-in, as for a paid ticket
      return NextResponse.json({ free: true, reference });
    }

    // "Pay with Yousend" at checkout: still a Paystack payment, recorded for the partner.
    // Bank transfer from the Yousend app first; card for buyers who already have their Yousend Naira card
    // (a physical card, so most won't have it yet).
    const payVia = body.payVia === "yousend" ? ("yousend" as const) : undefined;

    // Initialize Paystack transaction
    const paystackRes = await fetch(
      "https://api.paystack.co/transaction/initialize",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${PAYSTACK_SECRET}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email,
          amount: amountKobo,
          currency: "NGN",
          ...(payVia ? { channels: ["bank_transfer", "card"] } : {}),
          callback_url: `${APP_URL}/tickets/verify`,
          metadata: {
            eventId,
            eventTitle: quote.eventTitle.slice(0, 200),
            name: cleanName,
            phone: cleanPhone,
            ageRange,
            quantity: qty,
            ticketType: quote.ticketType ?? "",
            ...(couponCode ? { couponCode } : {}),
            ...(quote.atGate ? { soldAtGate: true } : {}),
            ...(payVia ? { payVia } : {}),
          },
        }),
      }
    );

    const paystackData = await paystackRes.json();

    if (!paystackData.status) {
      console.error("[paystack/initialize] Paystack rejected:", paystackData.message);
      return NextResponse.json({ error: "Payment provider error. Please try again." }, { status: 502 });
    }

    const { reference, authorization_url } = paystackData.data;

    // Save a pending ticket in Firestore before redirecting
    try {
      await createPendingTicket({
        eventId,
        eventTitle: quote.eventTitle.slice(0, 200),
        name: cleanName,
        email,
        phone: cleanPhone,
        ageRange,
        ...(limited ? { ageConfirmed: true } : {}),
        ...(guests.length ? { guests } : {}),
        termsAccepted: true,
        marketingConsent: marketingConsent === true,
        quantity: qty,
        ...(quote.ticketType ? { ticketType: quote.ticketType } : {}),
        ...(quote.atGate ? { soldAtGate: true } : {}),
        ...(payVia ? { payVia } : {}),
        amount: amountKobo,
        reference,
      }, couponCode);

    } catch (err) {
      return NextResponse.json({ error: err instanceof Error ? err.message : "Tickets are no longer available." }, { status: 409 });
    }
    return NextResponse.json({ authorization_url, reference });
  } catch (err) {
    console.error("[paystack/initialize]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
