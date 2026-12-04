import { NextRequest, NextResponse } from "next/server";
import { getAdminEmail } from "@/lib/session";
import { runPaystackCheck, type PaystackCheck } from "@/lib/paystackCheck";

export const maxDuration = 60;

// Re-used for a few minutes so opening the dashboard doesn't call Paystack every time
const CACHE_MS = 3 * 60 * 1000;
let cached: PaystackCheck | null = null;

/**
 * GET /api/admin/paystack-check[?fresh=1] — Admin-only. Compares what Paystack
 * collected with what the site recorded as paid (lib/paystackCheck.ts).
 */
export async function GET(req: NextRequest) {
  if (!(await getAdminEmail(req))) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  const fresh = req.nextUrl.searchParams.get("fresh") === "1";
  try {
    if (fresh || !cached || Date.now() - cached.checkedAt > CACHE_MS) cached = await runPaystackCheck();
    return NextResponse.json(cached, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[admin/paystack-check]", err);
    return NextResponse.json({ error: "Couldn't reach Paystack to check payments. Try again in a minute." }, { status: 502 });
  }
}
