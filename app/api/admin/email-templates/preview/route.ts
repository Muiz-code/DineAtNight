import { NextRequest, NextResponse } from "next/server";
import { getAdminEmail } from "@/lib/session";
import { parseTemplate } from "@/lib/emailTemplates";
import { renderSiteEmailPreview, renderVendorApprovalEmail } from "@/lib/resend";
import { findPlaceholders } from "@/lib/vendorEmailTemplates";
import {
  MAX_FIELD_LENGTH,
  findGaps,
  findUnknownPlaceholders,
  isSiteEmailKey,
  siteEmailDef,
  type SiteEmailFields,
} from "@/lib/siteEmailTemplates";

/**
 * POST /api/admin/email-templates/preview — renders only; never sends.
 *   { key, fields }  any editable email with sample details, as being edited
 *     → { subject, html, gaps, unknown }
 *   { template: { subject, preview, body }, ownerName?, brandName?, eventTitle?, eventDate?, venue? }
 *     a vendor approval email for a particular vendor (the vendor modal)
 *     → { subject, html, placeholders }
 */
export async function POST(req: NextRequest) {
  if (!(await getAdminEmail(req))) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  if (isSiteEmailKey(body.key)) {
    // Unsaved wording: render it as it stands (blank fields, unknown placeholders and all) so the editor can show it
    const raw = (body.fields ?? {}) as Record<string, unknown>;
    const fields: SiteEmailFields = {};
    for (const f of siteEmailDef(body.key).fields) {
      fields[f.key] = typeof raw[f.key] === "string" ? (raw[f.key] as string).slice(0, MAX_FIELD_LENGTH[f.kind]) : "";
    }
    try {
      const { subject, html } = renderSiteEmailPreview(body.key, fields);
      return NextResponse.json({
        subject,
        html,
        gaps: findGaps(body.key, fields),
        unknown: findUnknownPlaceholders(body.key, fields),
      });
    } catch (err) {
      console.error(`[email-templates] preview of "${body.key}" failed:`, err);
      return NextResponse.json({ error: "Preview failed." }, { status: 500 });
    }
  }

  const template = parseTemplate(body.template);
  if (typeof template === "string") return NextResponse.json({ error: template }, { status: 400 });

  const str = (k: string) => (typeof body[k] === "string" && body[k] ? (body[k] as string) : undefined);
  const { subject, html } = renderVendorApprovalEmail({
    template,
    ownerName: str("ownerName") ?? "Ada Okafor",
    brandName: str("brandName") ?? "Sample Suya Spot",
    eventTitle: str("eventTitle"),
    eventDate: str("eventDate"),
    venue: str("venue"),
  });
  return NextResponse.json({ subject, html, placeholders: findPlaceholders(template) });
}
