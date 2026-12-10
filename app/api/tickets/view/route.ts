import { NextRequest, NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { isValidReference } from "@/lib/payments";
import { toPublicTicket } from "@/lib/publicTicket";
import type { DanTicket } from "@/lib/firestore";

/**
 * GET /api/tickets/view?reference=… — the ticket page's data (lib/publicTicket.ts):
 * no phone, a masked email, no other tickets' references.
 *
 * Not rate-limited on purpose: guests at the venue share a few mobile-network
 * IPs, and references can't be guessed (Paystack's random codes).
 */
export async function GET(req: NextRequest) {
  const reference = req.nextUrl.searchParams.get("reference")?.trim();
  if (!isValidReference(reference)) return NextResponse.json({ error: "Ticket not found." }, { status: 404 });
  try {
    const snap = await adminDb().collection("tickets").doc(reference).get();
    if (!snap.exists) return NextResponse.json({ error: "Ticket not found." }, { status: 404 });
    const ticket = toPublicTicket({ ...(snap.data() as DanTicket), reference: snap.id });
    return NextResponse.json({ ticket }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[tickets/view]", reference, err);
    return NextResponse.json({ error: "Couldn't load the ticket. Please try again." }, { status: 500 });
  }
}
