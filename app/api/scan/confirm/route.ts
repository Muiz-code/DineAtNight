import { NextRequest, NextResponse } from "next/server";
import { isValidReference } from "@/lib/payments";
import { confirmTicketScan, getScanActor } from "@/lib/scanners";

/**
 * POST /api/scan/confirm — { reference, override? }
 * Admits a paid ticket at the gate and credits the scan to whoever is signed
 * in (admin or staff scanner). Returns only what the gate needs to see.
 * Tickets outside their tier's entry window come back too_early / too_late, and
 * tickets not on their own event's day (event over, later, or deleted) come
 * back wrong_event; `override: true` admits them anyway if this person may
 * override (an admin, or the one gate agent an admin gave override to).
 */
export async function POST(req: NextRequest) {
  const who = await getScanActor(req);
  if (!who) {
    return NextResponse.json({ error: "Your session has ended. Log in again." }, { status: 401 });
  }

  let reference: unknown;
  let override = false;
  try {
    const body = await req.json();
    reference = body.reference;
    override = body.override === true; // "Admit anyway" — honoured only for override holders
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  if (typeof reference === "string") reference = reference.trim();
  if (!isValidReference(reference)) {
    return NextResponse.json({ result: "not_found" });
  }

  try {
    return NextResponse.json(await confirmTicketScan(reference, who.actor, who.email, { override, canOverride: who.canOverride }));
  } catch (err) {
    console.error("[scan/confirm]", err);
    return NextResponse.json({ error: "Could not check the ticket. Try again." }, { status: 500 });
  }
}
