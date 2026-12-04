import { NextRequest, NextResponse } from "next/server";
import { getGateControls, getScanActor, setGateExtension } from "@/lib/scanners";

/**
 * Gate controls for whoever may override (admins, and the one gate agent an
 * admin gave override to): the next event's tier entry times, and extending
 * them for everyone with that tier.
 *
 * GET  /api/scan/gate → { controls }  (null when there's no upcoming event)
 * POST /api/scan/gate { eventId, tier | "all", earlyMinutes, lateMinutes } → { controls }
 *      Minutes are totals (0–240), not additions; 0 and 0 = back to the printed times.
 */
async function overrideHolder(req: NextRequest) {
  const who = await getScanActor(req);
  if (!who) return { error: NextResponse.json({ error: "Your session has ended. Log in again." }, { status: 401 }) };
  if (!who.canOverride) {
    return { error: NextResponse.json({ error: "Only an admin or the gate agent with override can change entry times." }, { status: 403 }) };
  }
  return { who };
}

export async function GET(req: NextRequest) {
  const { error } = await overrideHolder(req);
  if (error) return error;
  try {
    return NextResponse.json({ controls: await getGateControls() }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[scan/gate GET]", err);
    return NextResponse.json({ error: "Couldn't load the entry times. Try again." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const { who, error } = await overrideHolder(req);
  if (error) return error;
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const eventId = typeof body.eventId === "string" ? body.eventId : "";
  const tier = typeof body.tier === "string" ? body.tier : "";
  if (!eventId || eventId.includes("/") || !tier) return NextResponse.json({ error: "Invalid request." }, { status: 400 });

  try {
    const result = await setGateExtension(eventId, tier, body as { earlyMinutes: unknown; lateMinutes: unknown }, {
      name: who.actor.name,
      email: who.email,
    });
    if (result === "not_found") return NextResponse.json({ error: "That event wasn't found." }, { status: 404 });
    if (result === "no_tier") return NextResponse.json({ error: "That ticket type has no entry time to change." }, { status: 400 });
    return NextResponse.json({ controls: result });
  } catch (err) {
    console.error("[scan/gate POST]", err);
    return NextResponse.json({ error: "Couldn't change the entry time. Try again." }, { status: 500 });
  }
}
