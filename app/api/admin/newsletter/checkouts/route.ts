import { NextRequest, NextResponse } from "next/server";
import { getAdminEmail } from "@/lib/session";
import { listUnpaidCheckouts } from "@/lib/unpaidCheckouts";

// Asks Paystack which payments failed, which can take a few seconds
export const maxDuration = 60;

/**
 * GET /api/admin/newsletter/checkouts
 * → { ok, rows, paystackChecked } — people who started buying tickets and
 *   didn't finish, one per email (lib/unpaidCheckouts.ts). Admin-only.
 */
export async function GET(req: NextRequest) {
  if (!(await getAdminEmail(req))) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  try {
    const list = await listUnpaidCheckouts();
    return NextResponse.json({ ok: true, ...list }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[newsletter/checkouts] couldn't list unfinished checkouts:", err);
    return NextResponse.json({ error: "Couldn't load who didn't finish paying. Please refresh the page." }, { status: 500 });
  }
}
