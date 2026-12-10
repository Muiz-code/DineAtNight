import { NextRequest, NextResponse } from "next/server";
import { getScanActor } from "@/lib/scanners";
import { parseSubscription, pushPublicKey, removePushSubscription, savePushSubscription } from "@/lib/scanPush";
import { checkRateLimit } from "@/lib/rateLimit";
import { RATE_LIMIT_WINDOW_MS } from "@/lib/constants";

/**
 * Report alerts on the gate agent's phone (lib/scanPush.ts).
 * GET    — { publicKey } to subscribe with; null while alerts aren't set up.
 * POST   { subscription } — this phone gets alerts while the agent is logged in.
 * DELETE { endpoint } — this phone stops getting them.
 * Gate agents only: admins get theirs from the admin bell.
 */
const ended = () => NextResponse.json({ error: "Your session has ended. Log in again." }, { status: 401 });

export async function GET(req: NextRequest) {
  const who = await getScanActor(req);
  if (!who) return ended();
  return NextResponse.json({ publicKey: who.actor.kind === "staff" ? pushPublicKey() : null }, { headers: { "Cache-Control": "no-store" } });
}

async function readJson(req: NextRequest): Promise<Record<string, unknown> | null> {
  try {
    const body = await req.json();
    return body && typeof body === "object" ? body : null;
  } catch {
    return null;
  }
}

export async function POST(req: NextRequest) {
  const who = await getScanActor(req);
  if (!who) return ended();
  if (who.actor.kind !== "staff") return NextResponse.json({ error: "Admins get alerts from the bell in the admin panel." }, { status: 400 });
  if (!pushPublicKey()) return NextResponse.json({ error: "Phone alerts aren't set up yet. Ask an admin." }, { status: 503 });
  if (!(await checkRateLimit(`scan-push:${who.actor.id}`, 20, RATE_LIMIT_WINDOW_MS))) {
    return NextResponse.json({ error: "Too many tries. Wait a minute and try again." }, { status: 429 });
  }
  const body = await readJson(req);
  const sub = parseSubscription(body?.subscription);
  if (!sub) return NextResponse.json({ error: "This phone can't get alerts. Try another browser." }, { status: 400 });
  try {
    if (!(await savePushSubscription(who.actor.id, sub))) return ended();
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[scan/push POST]", err);
    return NextResponse.json({ error: "Couldn't switch alerts on. Try again." }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  const who = await getScanActor(req);
  if (!who) return ended();
  const body = await readJson(req);
  const endpoint = typeof body?.endpoint === "string" ? body.endpoint : "";
  if (endpoint && who.actor.kind === "staff") await removePushSubscription(who.actor.id, endpoint);
  return NextResponse.json({ ok: true });
}
