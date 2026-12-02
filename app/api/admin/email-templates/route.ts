import { NextRequest, NextResponse } from "next/server";
import { adminNameFor, getAdminEmail } from "@/lib/session";
import {
  isVendorPackage,
  listSiteEmails,
  listVendorTemplates,
  resetSiteEmail,
  saveSiteEmail,
  vendorEmailKey,
} from "@/lib/emailTemplates";
import { isSiteEmailKey, parseSiteEmailFields, type SiteEmailKey } from "@/lib/siteEmailTemplates";

/**
 * GET /api/admin/email-templates
 *   → { emails: StoredSiteEmail[] }   every editable email (saved or built-in wording)
 *     { templates: StoredVendorTemplate[] }  the vendor approval emails, as the vendor modal reads them
 */
export async function GET(req: NextRequest) {
  if (!(await getAdminEmail(req))) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }
  try {
    const [emails, templates] = await Promise.all([listSiteEmails(), listVendorTemplates()]);
    return NextResponse.json({ emails, templates });
  } catch (err) {
    console.error("[email-templates] couldn't read the saved emails:", err);
    return NextResponse.json({ error: "Could not load the emails. Please try again." }, { status: 500 });
  }
}

/**
 * POST /api/admin/email-templates
 *   { key, fields: { subject, preview, heading, … } }  save (fields per lib/siteEmailTemplates.ts)
 *   { key, reset: true }                                back to the built-in wording
 *   { package, subject, preview, body } / { package, reset: true }  the same for a vendor approval email (older callers)
 * Unknown {placeholders} are refused.
 */
export async function POST(req: NextRequest) {
  const adminEmail = await getAdminEmail(req);
  if (!adminEmail) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  let key: SiteEmailKey;
  let input: unknown;
  if (isSiteEmailKey(body.key)) {
    key = body.key;
    input = body.fields;
  } else if (isVendorPackage(body.package)) {
    key = vendorEmailKey(body.package);
    input = body;
  } else {
    return NextResponse.json({ error: "Unknown email." }, { status: 400 });
  }

  try {
    if (body.reset === true) {
      await resetSiteEmail(key);
      return NextResponse.json({ ok: true });
    }
    const parsed = parseSiteEmailFields(key, input);
    if (typeof parsed === "string") return NextResponse.json({ error: parsed }, { status: 400 });
    await saveSiteEmail(key, parsed, adminNameFor(adminEmail) ?? adminEmail);
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error(`[email-templates] couldn't save "${key}":`, err);
    return NextResponse.json({ error: "Could not save. Please try again." }, { status: 500 });
  }
}
