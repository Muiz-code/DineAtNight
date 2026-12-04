import { NextRequest, NextResponse } from "next/server";
import { getScanActor } from "@/lib/scanners";

/**
 * GET /api/scan/me — who may scan on this device: a signed-in admin or a
 * staff scanner with a live session. 401 when neither. canOverride = may
 * "Admit anyway" and extend entry times (admins, and the one gate agent given it).
 */
export async function GET(req: NextRequest) {
  const who = await getScanActor(req);
  if (!who) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  return NextResponse.json({
    kind: who.actor.kind,
    name: who.actor.name,
    scannerId: who.actor.kind === "staff" ? who.actor.id : null,
    canOverride: who.canOverride,
    scanCount: who.scanCount ?? null,
    admittedCount: who.admittedCount ?? null,
  });
}
