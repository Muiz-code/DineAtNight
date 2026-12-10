import { NextRequest, NextResponse, after } from "next/server";
import { adminNameFor, getAdminEmail } from "@/lib/session";
import { adminAction, adminReportsVersion, listAdminReports } from "@/lib/gateReports";
import { notifyAgent } from "@/lib/scanPush";

/**
 * GET  /api/admin/gate-reports?v=… — every recent gate report (lib/gateReports.ts).
 *      With the version the page last saw, answers { unchanged: true } after
 *      reading one document, so the bell can check every few seconds.
 * POST /api/admin/gate-reports { id, action: "seen" | "reply" | "resolve" | "reopen", text? }
 *      A reply or "resolve" also alerts the agent's phone (lib/scanPush.ts), after the response.
 */
export async function GET(req: NextRequest) {
  if (!(await getAdminEmail(req))) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  try {
    const version = await adminReportsVersion();
    if (version && req.nextUrl.searchParams.get("v") === version) {
      return NextResponse.json({ version, unchanged: true }, { headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json({ version, reports: await listAdminReports() }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[admin/gate-reports GET]", err);
    return NextResponse.json({ error: "Couldn't load the gate reports. Try again." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const email = await getAdminEmail(req);
  if (!email) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  try {
    const result = await adminAction(adminNameFor(email) ?? email, String(body.id ?? ""), body.action, body.text);
    if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
    const action = body.action;
    if (action === "reply" || (action === "resolve" && result.report.status === "resolved")) {
      const report = result.report;
      after(() => notifyAgent(report, action));
    }
    return NextResponse.json(result);
  } catch (err) {
    console.error("[admin/gate-reports POST]", err);
    return NextResponse.json({ error: "Couldn't save that. Try again." }, { status: 500 });
  }
}
