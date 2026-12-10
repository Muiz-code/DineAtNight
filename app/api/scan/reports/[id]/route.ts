import { NextRequest, NextResponse } from "next/server";
import { getScanActor } from "@/lib/scanners";
import { agentAction } from "@/lib/gateReports";

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/scan/reports/[id] { action: "reply", text } | { action: "seen" }
 * The agent answers in their own report, or marks the admins' answers seen.
 */
export async function POST(req: NextRequest, { params }: Ctx) {
  const who = await getScanActor(req);
  if (!who) return NextResponse.json({ error: "Your session has ended. Log in again." }, { status: 401 });
  const { id } = await params;
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  try {
    const result = await agentAction(who.actor, id, body.action, body.text);
    if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json(result);
  } catch (err) {
    console.error("[scan/reports/id POST]", id, err);
    return NextResponse.json({ error: "Couldn't send that. Try again." }, { status: 500 });
  }
}
