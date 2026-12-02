import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { processQueue } from "@/lib/newsletterSender";
import { MAX_HOPS, continueQueueSoon } from "@/lib/newsletterContinue";
import { RUN_BUDGET_MS } from "@/lib/newsletterQueue";

// Vercel Hobby: 300 s at most. Runs stop starting new sends at RUN_BUDGET_MS.
export const maxDuration = 300;
export const dynamic = "force-dynamic";

function authorised(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = Buffer.from(req.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

/**
 * GET /api/cron/newsletters — the daily newsletter run (vercel.json "crons",
 * 07:00 UTC = 08:00 Lagos; Hobby runs it somewhere in that hour). Vercel
 * sends `Authorization: Bearer $CRON_SECRET`.
 *
 * Sends queued campaigns oldest first within today's caps
 * (lib/newsletterSender.ts → processQueue). Safe if two runs overlap: each
 * campaign is sent by one run at a time (a lease), and every recipient is
 * marked before and after their email, so nobody gets it twice.
 * If the run gets near the time limit with allowance left, it starts a
 * follow-up run (?hop=n) instead of waiting for tomorrow.
 */
export async function GET(req: NextRequest) {
  const started = Date.now();
  if (!process.env.CRON_SECRET) {
    console.error("[cron/newsletters] CRON_SECRET is not set — queued newsletters won't send automatically");
    return NextResponse.json({ error: "Not configured" }, { status: 500 });
  }
  if (!authorised(req)) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  const hop = Math.min(MAX_HOPS, Math.max(0, Number(req.nextUrl.searchParams.get("hop")) || 0));
  try {
    const result = await processQueue({ deadline: started + RUN_BUDGET_MS });
    const continued = result.more ? continueQueueSoon(req.nextUrl.origin, hop) : false;
    console.log(`[cron/newsletters] hop ${hop}: ${result.campaigns} campaign(s), ${result.sent} sent, ${result.copies} copies${continued ? ", continuing" : ""}`);
    return NextResponse.json({ ok: true, ...result, continued });
  } catch (err) {
    console.error("[cron/newsletters] run failed:", err);
    return NextResponse.json({ error: "Run failed" }, { status: 500 });
  }
}
