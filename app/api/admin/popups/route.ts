import { NextRequest, NextResponse } from "next/server";
import { getAdminEmail } from "@/lib/session";
import { createPopup, listPopups } from "@/lib/popupsServer";

/** GET /api/admin/popups — every pop-up with its views and clicks. Admin-only. */
export async function GET(req: NextRequest) {
  if (!(await getAdminEmail(req))) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  try {
    return NextResponse.json({ popups: await listPopups() }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[admin/popups GET]", err);
    return NextResponse.json({ error: "Couldn't load the pop-ups. Please refresh." }, { status: 500 });
  }
}

/** POST /api/admin/popups — create a pop-up (as a draft). Admin-only. */
export async function POST(req: NextRequest) {
  const admin = await getAdminEmail(req);
  if (!admin) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  try {
    return NextResponse.json({ popup: await createPopup(body, admin) });
  } catch (err) {
    console.error("[admin/popups POST]", err);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Couldn't save the pop-up." }, { status: 400 });
  }
}
