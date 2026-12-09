import { NextRequest, NextResponse } from "next/server";
import { getAdminEmail } from "@/lib/session";
import { popupPageFor, toPublicPopup } from "@/lib/popups";
import { getPopup, isPopupId, livePopupsFor } from "@/lib/popupsServer";

/**
 * GET /api/popups?path=/event — the pop-ups showing on that page now (newest first; the site picks one at random).
 * GET /api/popups?preview=<id> — admins only: one pop-up whatever its status, to
 * preview it on the real page before it goes live ("Preview on site" in admin).
 */
export async function GET(req: NextRequest) {
  const preview = req.nextUrl.searchParams.get("preview");
  if (preview) {
    if (!(await getAdminEmail(req))) return NextResponse.json({ error: "Sign in to admin to preview pop-ups." }, { status: 401 });
    const popup = isPopupId(preview) ? await getPopup(preview) : null;
    if (!popup) return NextResponse.json({ error: "That pop-up no longer exists." }, { status: 404 });
    return NextResponse.json({ popups: [toPublicPopup(popup)], preview: true }, { headers: { "Cache-Control": "no-store" } });
  }
  const page = popupPageFor(req.nextUrl.searchParams.get("path") ?? "");
  if (!page) return NextResponse.json({ popups: [] });
  try {
    return NextResponse.json(
      { popups: await livePopupsFor(page) },
      // A minute's caching at the edge: going live / pausing shows within about a minute
      { headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=120" } },
    );
  } catch (err) {
    console.error("[popups GET]", err);
    return NextResponse.json({ popups: [] });
  }
}
