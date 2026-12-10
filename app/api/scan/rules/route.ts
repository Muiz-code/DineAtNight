import { NextRequest, NextResponse } from "next/server";
import { SCANNER_COOKIE, acceptGateRules } from "@/lib/scanners";

/**
 * POST /api/scan/rules — a ticket agent confirms they've read the gate rules
 * (lib/gateRules.ts). Counts for this login only; scanning stays locked until then.
 */
export async function POST(req: NextRequest) {
  try {
    if (!(await acceptGateRules(req.cookies.get(SCANNER_COOKIE)?.value))) {
      return NextResponse.json({ error: "Your session has ended. Log in again." }, { status: 401 });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[scan/rules]", err);
    return NextResponse.json({ error: "Couldn't save that. Try again." }, { status: 500 });
  }
}
