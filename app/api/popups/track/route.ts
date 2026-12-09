import { NextRequest, NextResponse } from "next/server";
import { checkRateLimit, clientIp } from "@/lib/rateLimit";
import { isPopupId, recordPopupEvent, type PopupEvent } from "@/lib/popupsServer";
import { POPUP_TRACK_RATE_LIMIT, RATE_LIMIT_WINDOW_MS } from "@/lib/constants";

/**
 * POST /api/popups/track — { id, type: "view" | "click" | "close", slide? }
 * Counts pop-up views and CTA clicks (Admin → Pop-ups). Sent with sendBeacon, so a
 * click that leaves the page still counts. Only live pop-ups count (not previews).
 */
export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(await req.text());
  } catch {
    return new NextResponse(null, { status: 400 });
  }
  const { id, type } = body;
  const slide = Number(body.slide);
  const ev: PopupEvent | null =
    type === "view" ? { type } : type === "close" ? { type } : type === "click" && Number.isInteger(slide) ? { type, slide } : null;
  if (!isPopupId(id) || !ev) return new NextResponse(null, { status: 400 });
  if (!(await checkRateLimit(`popup:${clientIp(req)}`, POPUP_TRACK_RATE_LIMIT, RATE_LIMIT_WINDOW_MS))) {
    return new NextResponse(null, { status: 429 });
  }
  try {
    await recordPopupEvent(id, ev);
  } catch (err) {
    console.error("[popups/track]", err);
  }
  return new NextResponse(null, { status: 204 });
}
