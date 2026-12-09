import { NextRequest, NextResponse } from "next/server";
import { getAdminEmail } from "@/lib/session";
import { deletePopup, updatePopup } from "@/lib/popupsServer";

type Ctx = { params: Promise<{ id: string }> };

/** PATCH /api/admin/popups/:id — { fields?, status? }: save edits and/or go live / pause. Admin-only. */
export async function PATCH(req: NextRequest, { params }: Ctx) {
  if (!(await getAdminEmail(req))) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  const { id } = await params;
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  try {
    await updatePopup(id, body);
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[admin/popups/:id PATCH]", err);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Couldn't save the change." }, { status: 400 });
  }
}

/** DELETE /api/admin/popups/:id — the pop-up and its counts. Admin-only. */
export async function DELETE(req: NextRequest, { params }: Ctx) {
  if (!(await getAdminEmail(req))) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  const { id } = await params;
  try {
    await deletePopup(id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[admin/popups/:id DELETE]", err);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Couldn't delete the pop-up." }, { status: 400 });
  }
}
