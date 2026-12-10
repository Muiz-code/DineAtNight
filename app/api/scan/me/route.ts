import { NextRequest, NextResponse } from "next/server";
import { currentGateEvent, getScanActor } from "@/lib/scanners";

/**
 * GET /api/scan/me — who may scan on this device: a signed-in admin or a
 * staff scanner with a live session. 401 when neither. canOverride = may
 * "Admit anyway" and extend entry times (admins, and the one gate agent given it).
 * A staff scanner's counts are for the current event (all-time if there's none),
 * so earlier events and test scans don't add up. rulesAccepted = the agent has
 * accepted the gate rules since logging in (always true for admins).
 */
export async function GET(req: NextRequest) {
  const who = await getScanActor(req);
  if (!who) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  let scanCount = who.scanCount ?? null;
  let admittedCount = who.admittedCount ?? null;
  let countsFor: string | null = null;
  if (scanCount !== null) {
    try {
      const event = await currentGateEvent();
      if (event) {
        const c = who.eventCounts?.[event.id];
        scanCount = c?.scans ?? 0;
        admittedCount = c?.admitted ?? 0;
        countsFor = event.title;
      }
    } catch (err) {
      console.error("[scan/me] current event lookup failed; showing all-time counts", err);
    }
  }
  return NextResponse.json({
    kind: who.actor.kind,
    name: who.actor.name,
    scannerId: who.actor.kind === "staff" ? who.actor.id : null,
    canOverride: who.canOverride,
    rulesAccepted: who.rulesAccepted,
    scanCount,
    admittedCount,
    countsFor,
  });
}
