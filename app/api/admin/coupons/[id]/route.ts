import { NextRequest, NextResponse } from "next/server";
import { getAdminEmail } from "@/lib/session";
import { assignCodeTiers, deleteCouponCampaign, getCouponCampaign, updateCouponCampaign } from "@/lib/couponAdmin";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/admin/coupons/:id — a campaign with all its codes and who used them. Admin-only. */
export async function GET(req: NextRequest, { params }: Ctx) {
  if (!(await getAdminEmail(req))) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  const { id } = await params;
  try {
    const found = await getCouponCampaign(id);
    if (!found) return NextResponse.json({ error: "That campaign no longer exists." }, { status: 404 });
    return NextResponse.json(found, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[admin/coupons/:id GET]", err);
    return NextResponse.json({ error: "Couldn't load this campaign. Please refresh." }, { status: 500 });
  }
}

/**
 * PATCH /api/admin/coupons/:id — { name?, active?, expiresAt?, tiers?, percentOff? },
 * or { tierCounts } to share out the unused codes between ticket types. Admin-only.
 */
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
    if (body.tierCounts !== undefined) {
      const tierCounts = await assignCodeTiers(id, body.tierCounts);
      return NextResponse.json({ ok: true, tierCounts });
    }
    await updateCouponCampaign(id, {
      name: body.name,
      active: body.active,
      expiresAt: body.expiresAt,
      tiers: body.tiers,
      percentOff: body.percentOff,
      allowUpgrade: body.allowUpgrade,
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[admin/coupons/:id PATCH]", err);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Couldn't save the change." }, { status: 400 });
  }
}

/** DELETE /api/admin/coupons/:id — only while no code has been used. Admin-only. */
export async function DELETE(req: NextRequest, { params }: Ctx) {
  if (!(await getAdminEmail(req))) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  const { id } = await params;
  try {
    await deleteCouponCampaign(id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[admin/coupons/:id DELETE]", err);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Couldn't delete the campaign." }, { status: 400 });
  }
}
