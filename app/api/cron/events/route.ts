import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { adminDb } from "@/lib/firebase-admin";
import { eventPhase } from "@/lib/eventDay";
import { timestampMillis } from "@/lib/entryWindow";
import { PAGES_FOR } from "@/lib/publicPages";
import { endGateShift } from "@/lib/scanners";

export const dynamic = "force-dynamic";

function authorised(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = Buffer.from(req.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

/**
 * GET /api/cron/events — daily at 05:05 UTC (06:05 Lagos), from vercel.json.
 * Vercel sends `Authorization: Bearer $CRON_SECRET`.
 *
 * Marks every event that's over (06:00 Lagos the morning after its date,
 * lib/eventDay.ts) as past and ended, switches its door sales off,
 * rebuilds the public event pages, and signs every gate agent out (unused
 * codes cancelled too; lib/scanners.ts endGateShift). Drafts and events already past are left
 * alone, and an admin can still mark one upcoming again by hand.
 */
export async function GET(req: NextRequest) {
  if (!process.env.CRON_SECRET) {
    console.error("[cron/events] CRON_SECRET is not set — events won't move to past automatically");
    return NextResponse.json({ error: "Not configured" }, { status: 500 });
  }
  if (!authorised(req)) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  try {
    const db = adminDb();
    const snap = await db.collection("events").where("isPast", "==", false).get();
    const now = Date.now();
    // Active events only: a draft with an old date must not appear among past events on the site
    const over = snap.docs.filter((d) => d.get("status") === "active" && eventPhase(timestampMillis(d.get("date")), now) === "over");
    for (const doc of over) {
      await doc.ref.update({ isPast: true, status: "ended", gateSalesOpen: false });
      console.log(`[cron/events] marked "${doc.get("title")}" (${doc.id}) as past`);
    }
    if (over.length) PAGES_FOR.events.forEach((p) => revalidatePath(p));

    // The night is over: sign every gate agent out. A failure here mustn't undo the above.
    let gate: { loggedOut: number; codesCancelled: number } | null = null;
    if (over.length) {
      try {
        gate = await endGateShift(over.map((d) => String(d.get("title") ?? d.id)));
        console.log(`[cron/events] gate shift ended: ${gate.loggedOut} agents logged out, ${gate.codesCancelled} unused codes cancelled`);
      } catch (err) {
        console.error("[cron/events] couldn't log the gate agents out:", err);
      }
    }
    return NextResponse.json({ checked: snap.docs.length, markedPast: over.map((d) => d.id), gate });
  } catch (err) {
    console.error("[cron/events] failed:", err);
    return NextResponse.json({ error: "Failed" }, { status: 500 });
  }
}
