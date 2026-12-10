import { NextRequest, NextResponse } from "next/server";
import { getScanActor } from "@/lib/scanners";
import { createReport, listAgentReports, reportableAgents } from "@/lib/gateReports";
import { checkRateLimit } from "@/lib/rateLimit";
import { RATE_LIMIT_WINDOW_MS } from "@/lib/constants";

/** Reports one agent may send per hour (a stuck "send" button, not real use). */
const REPORTS_PER_HOUR = 30;

const ended = () => NextResponse.json({ error: "Your session has ended. Log in again." }, { status: 401 });

/**
 * GET  /api/scan/reports?v=… — the signed-in agent's gate reports (lib/gateReports.ts).
 *      With the version they last saw, answers { unchanged: true } without reading them.
 *      ?agents=1 — the agents a lost-phone report can name.
 * POST /api/scan/reports { type, text?, ticketReference?, phoneOfId? } — send a report.
 */
export async function GET(req: NextRequest) {
  const who = await getScanActor(req);
  if (!who) return ended();
  try {
    if (req.nextUrl.searchParams.get("agents") === "1") {
      return NextResponse.json({ agents: await reportableAgents() }, { headers: { "Cache-Control": "no-store" } });
    }
    const version = who.reportsVersion ?? "";
    const seen = req.nextUrl.searchParams.get("v");
    if (version && seen === version) return NextResponse.json({ version, unchanged: true }, { headers: { "Cache-Control": "no-store" } });
    return NextResponse.json({ version, reports: await listAgentReports(who.actor.id) }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[scan/reports GET]", err);
    return NextResponse.json({ error: "Couldn't load your reports. Try again." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const who = await getScanActor(req);
  if (!who) return ended();
  if (!(await checkRateLimit(`gate-report:${who.actor.id}`, REPORTS_PER_HOUR, RATE_LIMIT_WINDOW_MS))) {
    return NextResponse.json({ error: "Too many reports. Find an admin in person." }, { status: 429 });
  }
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  try {
    const result = await createReport(who.actor, body);
    if ("error" in result) return NextResponse.json({ error: result.error }, { status: 400 });
    return NextResponse.json(result);
  } catch (err) {
    console.error("[scan/reports POST]", err);
    return NextResponse.json({ error: "Couldn't send the report. Try again, or find an admin in person." }, { status: 500 });
  }
}
