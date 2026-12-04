import { NextRequest, NextResponse } from "next/server";
import { getAdminEmail } from "@/lib/session";
import { isValidReference } from "@/lib/payments";
import { previewCheckoutReminder, sendCheckoutReminder } from "@/lib/checkoutReminder";

/**
 * Reminder emails for unfinished checkouts (lib/checkoutReminder.ts). Admin-only.
 *   GET  ?reference=…        → { to, subject, html, reminderSentAt } — the email as it would go out
 *   POST { reference }       → sends it → { sentTo, sentAt }
 */
export async function GET(req: NextRequest) {
  if (!(await getAdminEmail(req))) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  const reference = req.nextUrl.searchParams.get("reference");
  if (!isValidReference(reference)) return NextResponse.json({ error: "Invalid reference." }, { status: 400 });
  try {
    const result = await previewCheckoutReminder(reference);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });
    return NextResponse.json(result);
  } catch (err) {
    console.error("[remind] preview failed:", err);
    return NextResponse.json({ error: "The preview couldn't be loaded. Try again." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const admin = await getAdminEmail(req);
  if (!admin) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  const body = await req.json().catch(() => null);
  const reference = body?.reference;
  if (!isValidReference(reference)) return NextResponse.json({ error: "Invalid reference." }, { status: 400 });
  try {
    const result = await sendCheckoutReminder(reference, admin);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });
    return NextResponse.json(result);
  } catch (err) {
    console.error("[remind] send failed:", err);
    return NextResponse.json({ error: "The reminder couldn't be sent. Try again." }, { status: 500 });
  }
}
