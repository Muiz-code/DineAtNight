/**
 * Server-side email sending via Resend.
 * All functions here are server-only — never import this from client components.
 *
 * Environment variables required (server-only, no NEXT_PUBLIC_ prefix):
 *   RESEND_API_KEY       — Resend API key
 *   RESEND_FROM_EMAIL    — Verified sender address (e.g. hello@dineatnight.com)
 *   RESEND_ADMIN_EMAIL   — Admin inbox for notification emails
 */

import { Resend } from "resend";
import { VENDOR_APPROVAL_DEFAULTS } from "./constants";
import {
  renderBodyHtml,
  renderBodyText,
  renderLine as renderVendorLine,
  type TemplateVars,
  type VendorEmailTemplate,
} from "./vendorEmailTemplates";
import {
  isDefaultWording,
  listItems,
  pickVars,
  renderInlineHtml,
  renderLine,
  renderTextHtml,
  renderTextPlain,
  siteEmailDef,
  splitIcon,
  splitStep,
  type EmailVars,
  type SiteEmailFields,
  type SiteEmailKey,
} from "./siteEmailTemplates";
import { getSiteEmailFields } from "./emailTemplates";
import {
  STAFF_PASS_HELP_EMAIL,
  moreStaffPassesMailto,
  naira,
  staffPassLabel,
  type StaffPassPayer,
} from "./staffPassRules";
import { hmacHex } from "./session";
import { renderBroadcastEmail, broadcastHeaders } from "./broadcastEmail";
import { recordEmailSent } from "./emailQuota";

// Created on first send: the SDK throws when the key is missing, which would
// otherwise crash every route that imports this file (e.g. a local .env.local
// without RESEND_API_KEY). Without a key, sends just fail and return false.
let resendClient: Resend | null = null;
function getResend(): Resend | null {
  const key = process.env.RESEND_API_KEY;
  if (!key) return null;
  return (resendClient ??= new Resend(key));
}
const FROM_EMAIL = process.env.RESEND_FROM_EMAIL ?? "hello@dineatnight.com";
const FROM = `Dine At Night <${FROM_EMAIL}>`;
const ADMIN_TO = process.env.RESEND_ADMIN_EMAIL ?? "hello@dineatnight.com";
const APP_URL = (
  process.env.NEXT_PUBLIC_APP_URL ?? "https://www.dineatnight.com"
).replace(/\/$/, "");
// ── Unsubscribe token (HMAC-SHA256 of email) ──────────────────────────────────
export async function generateUnsubscribeUrl(email: string): Promise<string> {
  const normalized = email.toLowerCase().trim();
  const token = await hmacHex(normalized);
  if (!token) return `${APP_URL}/unsubscribe`;
  return `${APP_URL}/api/unsubscribe?email=${encodeURIComponent(normalized)}&token=${token}`;
}

/**
 * The recipient's unsubscribe link for an email that must go out regardless
 * (tickets, orders, vendor decisions): never throws, so a signing problem
 * can't stop the email — it falls back to the plain /unsubscribe page.
 */
async function unsubscribeLinkFor(email: string): Promise<string> {
  try {
    return await generateUnsubscribeUrl(email);
  } catch (err) {
    console.error("[resend] couldn't make the unsubscribe link:", err);
    return `${APP_URL}/unsubscribe`;
  }
}

/**
 * Footer wording under every email to a customer or vendor (emails to the
 * admin team leave it out). Unsubscribing only stops newsletters and updates:
 * /api/unsubscribe adds the address to suppressed_emails, which only the Email
 * List and the campaign queue read — tickets, orders and vendor emails still go.
 */
export const UNSUBSCRIBE_PROMPT = "Don't want our newsletters or updates?";
export const STILL_GET_NOTE = "You'll still get emails about your tickets, orders and applications.";

type Unsubscribe = {
  url: string;
  /** Tickets, orders, vendor decisions…: says what keeps coming after unsubscribing */
  transactional: boolean;
};

function unsubscribeFooterHtml({ url, transactional }: Unsubscribe): string {
  return `<p style="margin:10px 0 0;color:#808080;font-size:10px;line-height:1.6;">
                ${escapeHtml(UNSUBSCRIBE_PROMPT)} <a href="${escapeHtml(url)}" style="color:#808080;text-decoration:underline;">Unsubscribe</a>${transactional ? `<br/>${escapeHtml(STILL_GET_NOTE)}` : ""}
              </p>`;
}

function unsubscribeFooterText({ url, transactional }: Unsubscribe): string {
  return `\n\n---\n${UNSUBSCRIBE_PROMPT} Unsubscribe: ${url}${transactional ? `\n${STILL_GET_NOTE}` : ""}`;
}

// ── HTML escaping ─────────────────────────────────────────────────────────────
// Every user-supplied value must pass through here before going into email HTML.
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Shallow copy of `data` with every string (and string-array entry) HTML-escaped. */
function escapeFields<T extends object>(data: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    out[k] = typeof v === "string" ? escapeHtml(v)
      : Array.isArray(v) ? v.map((x) => (typeof x === "string" ? escapeHtml(x) : x))
      : v;
  }
  return out as T;
}

// ── Base HTML wrapper ─────────────────────────────────────────────────────────
/**
 * `preheader` is the inbox preview line shown after the subject (hidden in the email itself).
 * `unsubscribe` adds the unsubscribe line to the footer — every email to a customer or vendor.
 */
function baseEmail(accent: string, body: string, preheader?: string, unsubscribe?: Unsubscribe): string {
  const glow = accent === "#00FF41"
    ? "rgba(0,255,65,0.4)"
    : accent === "#FF3333"
      ? "rgba(255,51,51,0.4)"
      : "rgba(255,255,0,0.4)";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width,initial-scale=1"/>
  <meta http-equiv="X-UA-Compatible" content="IE=edge"/>
  <title>Dine At Night</title>
</head>
<body style="margin:0;padding:0;background:#000000;font-family:Arial,Helvetica,sans-serif;-webkit-font-smoothing:antialiased;">
${preheader ? `  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${preheader}</div>
` : ""}  <table width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#000000;min-height:100vh;">
    <tr>
      <td align="center" style="padding:1px;">

        <!-- Card -->
        <table width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;width:100%;background:#080808;border:1px solid ${accent}30;border-radius:16px;overflow:hidden;">

          <!-- Header -->
          <tr>
            <td align="center" style="padding:24px 16px 20px;border-bottom:1px solid ${accent}18;">
              <p style="margin:0 0 6px;color:${accent};font-size:11px;font-weight:700;letter-spacing:0.35em;text-transform:uppercase;text-shadow:0 0 12px ${glow};">DINE AT NIGHT</p>
              <p style="margin:0;color:#808080;font-size:10px;letter-spacing:0.2em;text-transform:uppercase;">Nigeria's First Night Food Market</p>
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td style="padding:24px 16px;">
              ${body}
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td align="center" style="padding:20px 16px;border-top:1px solid ${accent}12;background:#050505;">
              <p style="margin:0 0 6px;color:#808080;font-size:11px;">© Dine At Night · Lagos, Nigeria</p>
              <p style="margin:0;color:#808080;font-size:10px;">
                <a href="${APP_URL}" style="color:#808080;text-decoration:none;">${APP_URL.replace("https://", "")}</a>
              </p>
              ${unsubscribe ? unsubscribeFooterHtml(unsubscribe) : ""}
            </td>
          </tr>

        </table>
        <!-- /Card -->

      </td>
    </tr>
  </table>
</body>
</html>`;
}

// ── Reusable HTML snippets ─────────────────────────────────────────────────────
function detailRow(label: string, value: string): string {
  return `
  <tr>
    <td style="padding:7px 0;border-bottom:1px solid #111;">
      <table width="100%" cellpadding="0" cellspacing="0" border="0">
        <tr>
          <td style="color:#808080;font-size:10px;font-weight:700;letter-spacing:0.25em;text-transform:uppercase;width:40%;">${label}</td>
          <td align="right" style="color:#ccc;font-size:13px;font-weight:600;">${value}</td>
        </tr>
      </table>
    </td>
  </tr>`;
}

function ctaButton(href: string, label: string, accent: string): string {
  return `
  <table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:28px;">
    <tr>
      <td align="center">
        <a href="${href}" style="display:inline-block;padding:14px 36px;background:${accent};color:#000;font-size:12px;font-weight:900;letter-spacing:0.25em;text-transform:uppercase;text-decoration:none;border-radius:100px;">${label}</a>
      </td>
    </tr>
  </table>`;
}

function heading(text: string, accent: string): string {
  const glow = accent === "#00FF41"
    ? "rgba(0,255,65,0.5)"
    : accent === "#FF3333"
      ? "rgba(255,51,51,0.5)"
      : "rgba(255,255,0,0.5)";
  return `<h1 style="margin:0 0 8px;color:${accent};font-size:22px;font-weight:900;text-transform:uppercase;letter-spacing:0.1em;text-shadow:0 0 20px ${glow};">${text}</h1>`;
}

/** "2026-12-17" → "17th December" (Lagos time). Returns the input if unparseable. */
export function formatOrdinalDate(iso: string): string {
  // Date-only strings parse as UTC midnight — pin them to Lagos so the day doesn't shift
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso}T12:00:00+01:00` : iso);
  if (isNaN(d.getTime())) return iso;
  const parts = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    timeZone: "Africa/Lagos",
  }).formatToParts(d);
  const day = Number(parts.find((x) => x.type === "day")?.value);
  const month = parts.find((x) => x.type === "month")?.value;
  const suffix =
    day % 100 >= 11 && day % 100 <= 13
      ? "th"
      : (["th", "st", "nd", "rd"][day % 10] ?? "th");
  return `${day}${suffix} ${month}`;
}

// ── send helper ───────────────────────────────────────────────────────────────
// Every email here (tickets, vendors, contact, tests) counts towards Resend's
// free daily allowance, which queued newsletters share (lib/emailQuota.ts).
async function send(opts: {
  to: string | string[];
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string>;
  /** The same link baseEmail put in the footer: adds it to the plain text, plus the List-Unsubscribe headers */
  unsubscribe?: Unsubscribe;
}): Promise<boolean> {
  const resend = getResend();
  if (!resend) {
    console.error("[resend] RESEND_API_KEY is not set — email not sent:", opts.subject);
    return false;
  }
  const headers = opts.headers ?? (opts.unsubscribe ? broadcastHeaders(opts.unsubscribe.url) : undefined);
  try {
    const { error } = await resend.emails.send({
      from: FROM,
      to: opts.to,
      subject: opts.subject,
      html: opts.html,
      text: opts.unsubscribe ? opts.text + unsubscribeFooterText(opts.unsubscribe) : opts.text,
      ...(headers ? { headers } : {}),
    });
    if (error) {
      console.error("[resend] send error:", error);
      return false;
    }
    await recordEmailSent("resend", Array.isArray(opts.to) ? opts.to.length : 1);
    return true;
  } catch (err) {
    console.error("[resend] unexpected error:", err);
    return false;
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// ADMIN NOTIFICATIONS
// Sent only to the team inbox (RESEND_ADMIN_EMAIL), so no unsubscribe line.
// ══════════════════════════════════════════════════════════════════════════════

export async function notifyAdminContact(data: {
  name: string;
  email: string;
  topic: string;
  message: string;
}): Promise<boolean> {
  const h = escapeFields(data);
  const html = baseEmail("#FFFF00", `
    ${heading("New Contact Message", "#FFFF00")}
    <p style="margin:0 0 24px;color:#666;font-size:13px;">Received via dineatnight.com</p>
    <table width="100%" cellpadding="0" cellspacing="0" border="0">
      ${detailRow("From", h.name)}
      ${detailRow("Email", h.email)}
      ${detailRow("Topic", h.topic)}
    </table>
    <div style="margin-top:20px;padding:16px;background:#0d0d0d;border-left:3px solid #FFFF0040;border-radius:4px;">
      <p style="margin:0 0 6px;color:#808080;font-size:10px;text-transform:uppercase;letter-spacing:0.2em;">Message</p>
      <p style="margin:0;color:#bbb;font-size:13px;line-height:1.7;">${h.message.replace(/\n/g, "<br/>")}</p>
    </div>
    ${ctaButton(`mailto:${encodeURIComponent(data.email)}`, "Reply to " + h.name, "#FFFF00")}
  `);

  return send({
    to: ADMIN_TO,
    subject: `New Contact: ${data.topic} — ${data.name}`,
    html,
    text: `New contact from ${data.name} (${data.email})\nTopic: ${data.topic}\n\n${data.message}`,
  });
}

export async function notifyAdminVendorApplied(data: {
  ownerName: string;
  brandName: string;
  email: string;
  phone?: string;
  instagram?: string;
  categories?: string[];
  description?: string;
}): Promise<boolean> {
  const h = escapeFields(data);
  const html = baseEmail("#FF3333", `
    ${heading("New Vendor Application", "#FF3333")}
    <p style="margin:0 0 24px;color:#666;font-size:13px;">A new vendor has applied to Dine At Night.</p>
    <table width="100%" cellpadding="0" cellspacing="0" border="0">
      ${detailRow("Brand", h.brandName)}
      ${detailRow("Owner", h.ownerName)}
      ${detailRow("Email", h.email)}
      ${h.phone ? detailRow("Phone", h.phone) : ""}
      ${h.instagram ? detailRow("Instagram", h.instagram) : ""}
      ${h.categories?.length ? detailRow("Categories", h.categories.join(", ")) : ""}
    </table>
    ${h.description ? `
    <div style="margin-top:20px;padding:16px;background:#0d0d0d;border-left:3px solid #FF333340;border-radius:4px;">
      <p style="margin:0 0 6px;color:#808080;font-size:10px;text-transform:uppercase;letter-spacing:0.2em;">Description</p>
      <p style="margin:0;color:#bbb;font-size:13px;line-height:1.7;">${h.description}</p>
    </div>` : ""}
    ${ctaButton(`${APP_URL}/admin/vendors`, "Review Application", "#FF3333")}
  `);

  return send({
    to: ADMIN_TO,
    subject: `New Vendor Application — ${data.brandName}`,
    html,
    text: `Brand: ${data.brandName}\nOwner: ${data.ownerName}\nEmail: ${data.email}\nReview: ${APP_URL}/admin/vendors`,
  });
}

export async function notifyAdminTestimonial(data: {
  name: string;
  type: "vendor" | "user";
  quote: string;
  eventTitle?: string;
}): Promise<boolean> {
  const h = escapeFields(data);
  const html = baseEmail("#00FF41", `
    ${heading("New Testimonial", "#00FF41")}
    <p style="margin:0 0 24px;color:#666;font-size:13px;">Pending your approval before going live.</p>
    <table width="100%" cellpadding="0" cellspacing="0" border="0">
      ${detailRow("Name", h.name)}
      ${detailRow("Type", h.type === "vendor" ? "Vendor" : "Event Attendee")}
      ${h.eventTitle ? detailRow("Event", h.eventTitle) : ""}
    </table>
    <div style="margin-top:20px;padding:20px;background:#0d0d0d;border-left:3px solid #00FF4140;border-radius:4px;">
      <p style="margin:0 0 8px;color:#00FF41;font-size:18px;opacity:0.4;">&ldquo;</p>
      <p style="margin:0;color:#ccc;font-size:14px;line-height:1.8;font-style:italic;">${h.quote}</p>
    </div>
    ${ctaButton(`${APP_URL}/admin/testimonials`, "Approve or Reject", "#00FF41")}
  `);

  return send({
    to: ADMIN_TO,
    subject: `New Testimonial — ${data.name}`,
    html,
    text: `New testimonial from ${data.name} (${data.type})\n"${data.quote}"\nManage: ${APP_URL}/admin/testimonials`,
  });
}

// ══════════════════════════════════════════════════════════════════════════════
// USER CONFIRMATIONS
// The wording of each is editable in admin (/admin/email-templates): fields
// from lib/siteEmailTemplates.ts, saved in Firestore (lib/emailTemplates.ts).
// Each render* function is pure — the admin preview uses it with sample data —
// and builds the fixed parts (ticket card, order box, buttons, footer) itself.
// Plain text: while the wording is the built-in one, the plain-text part is
// exactly what it was before the wording became editable; once edited, it is
// built from the edited wording.
// ══════════════════════════════════════════════════════════════════════════════

type Rendered = { subject: string; html: string; text: string };

/** The inbox preview line, escaped for baseEmail — undefined when blank. */
function preheaderFor(fields: SiteEmailFields, vars: EmailVars): string | undefined {
  const line = renderLine(fields.preview ?? "", vars);
  return line ? escapeHtml(line) : undefined;
}

const headingHtml = (fields: SiteEmailFields, vars: EmailVars, accent: string) => {
  const text = renderLine(fields.heading ?? "", vars);
  return text ? heading(escapeHtml(text), accent) : "";
};

/** Plain-text blocks, blank ones dropped. */
const joinText = (...blocks: (string | false | undefined)[]) =>
  blocks.map((b) => (b || "").trim()).filter(Boolean).join("\n\n");

const plain = (fields: SiteEmailFields, key: string, vars: EmailVars) => renderTextPlain(fields[key] ?? "", vars);

/** The link the admin preview shows in place of the recipient's own unsubscribe link. */
const previewUnsubscribe = (transactional: boolean): Unsubscribe => ({ url: `${APP_URL}/unsubscribe`, transactional });

// ── Contact form ──────────────────────────────────────────────────────────────

type ContactData = { name: string; email: string; topic: string };

export function renderContactConfirmationEmail(
  data: Omit<ContactData, "email">,
  fields: SiteEmailFields,
  unsubscribe: Unsubscribe,
): Rendered {
  const key = "contact_confirmation";
  const accent = "#FFFF00";
  const vars = pickVars(key, data);
  const note = renderTextHtml(fields.note, vars, {
    paragraph: "margin:0;color:#555;font-size:12px;line-height:1.7;",
    nextParagraph: "margin:8px 0 0;color:#555;font-size:12px;line-height:1.7;",
    accent,
  });
  const html = baseEmail(accent, `
    ${headingHtml(fields, vars, accent)}
    ${renderTextHtml(fields.intro, vars, { paragraph: "margin:0 0 24px;color:#888;font-size:14px;line-height:1.7;", accent })}
    ${note ? `<div style="padding:16px 20px;background:#0d0d0d;border:1px solid #FFFF0018;border-radius:8px;">
      ${note}
    </div>` : ""}
    ${ctaButton(`${APP_URL}`, "Visit Dine At Night", accent)}
  `, preheaderFor(fields, vars), unsubscribe);

  return {
    subject: renderLine(fields.subject, vars),
    html,
    text: isDefaultWording(key, fields)
      ? `Hi ${data.name}, we received your message about "${data.topic}" and will reply within 24–48 hours.`
      : joinText(renderLine(fields.heading, vars), plain(fields, "intro", vars), plain(fields, "note", vars), `Visit Dine At Night: ${APP_URL}`),
  };
}

export async function sendContactConfirmationEmail(data: ContactData): Promise<boolean> {
  const unsubscribe = { url: await unsubscribeLinkFor(data.email), transactional: true };
  const fields = await getSiteEmailFields("contact_confirmation");
  return send({ to: data.email, ...renderContactConfirmationEmail(data, fields, unsubscribe), unsubscribe });
}

// ── Tickets ───────────────────────────────────────────────────────────────────

type TicketEmailData = {
  name: string;
  email: string;
  eventTitle: string;
  /** Adds the Date row to the ticket card */
  eventDate?: Date;
  quantity: number;
  amount: number;
  reference: string;
  /** Guest copy: the buyer who sent this ticket (hides the amount paid). */
  sentBy?: string;
  /** Buyer copy: the guests whose tickets were emailed to them. */
  guests?: { name: string; email: string }[];
  /** The tier's entry window, e.g. "8:00 PM – 12:00 AM" — the gate refuses entry outside it. */
  entryTime?: string;
  /** Issued free with a coupon code: shows "Free" instead of ₦0. */
  free?: boolean;
  /** For the {ticketType}, {venue} and {eventDate} placeholders only — the ticket card doesn't change */
  ticketType?: string;
  venue?: string;
  /** e.g. "17th December"; defaults to eventDate */
  eventDateLabel?: string;
  /** A vendor staff pass: "Vendor staff · Brand" on the card, the staff-pass wording. */
  staffPass?: { brandName: string; paidByVendor: boolean };
};

/** Which editable wording a ticket email uses. */
const ticketEmailKey = (data: Pick<TicketEmailData, "sentBy" | "staffPass">): SiteEmailKey =>
  data.staffPass ? "ticket_staff_pass" : data.sentBy ? "ticket_guest" : "ticket_confirmation";

export function renderTicketConfirmationEmail(
  data: Omit<TicketEmailData, "email">,
  fields: SiteEmailFields,
  unsubscribe: Unsubscribe,
): Rendered {
  const h = escapeFields(data);
  const staff = data.staffPass;
  const isGuest = !!data.sentBy && !staff;
  const key = ticketEmailKey(data);
  const accent = "#00FF41";
  const vars = pickVars(key, {
    name: data.name,
    eventTitle: data.eventTitle,
    eventDate: data.eventDateLabel ?? (data.eventDate ? formatOrdinalDate(data.eventDate.toISOString()) : ""),
    venue: data.venue,
    ticketType: data.ticketType,
    quantity: String(data.quantity),
    reference: data.reference,
    entryTime: data.entryTime,
    sentBy: data.sentBy,
    brandName: staff?.brandName,
  });
  const guests = (data.guests ?? []).map((g) => ({ name: escapeHtml(g.name), email: escapeHtml(g.email) }));
  const amountNaira = (h.amount / 100).toLocaleString("en-NG", {
    style: "currency",
    currency: "NGN",
    maximumFractionDigits: 0,
  });
  const ticketUrl = `${APP_URL}/tickets/${data.reference}`;

  const html = baseEmail(accent, `
    <!-- Check icon -->
    <div style="text-align:center;margin-bottom:24px;">
      <div style="display:inline-block;width:56px;height:56px;border-radius:50%;background:#00FF4115;border:2px solid #00FF4140;line-height:56px;font-size:26px;">✓</div>
    </div>

    <div style="text-align:center;margin-bottom:32px;">
      ${headingHtml(fields, vars, accent)}
      <p style="margin:6px 0 0;color:#555;font-size:13px;letter-spacing:0.1em;text-transform:uppercase;">${h.eventTitle}</p>
      ${renderTextHtml(fields.intro, vars, { paragraph: "margin:12px 0 0;color:#888;font-size:14px;", accent })}
    </div>

    <!-- Ticket card -->
    <div style="background:#0a0a0a;border:1px solid #00FF4125;border-radius:12px;overflow:hidden;margin-bottom:28px;">
      <!-- Top accent bar -->
      <div style="height:3px;background:linear-gradient(90deg,transparent,#00FF41,transparent);"></div>
      <div style="padding:24px 28px;">
        <table width="100%" cellpadding="0" cellspacing="0" border="0">
          ${detailRow("Name", h.name)}
          ${staff ? detailRow("Pass", escapeHtml(staffPassLabel(staff.brandName))) : ""}
          ${h.eventDate ? detailRow("Date", h.eventDate.toDateString()) : ""}
          ${detailRow("Tickets", guests.length ? `1× (yours) + ${guests.length} sent to guests` : `${h.quantity}×`)}
          ${h.entryTime ? detailRow("Entry", h.entryTime) : ""}
          ${isGuest ? "" : staff?.paidByVendor ? detailRow("Paid By", escapeHtml(staff.brandName)) : detailRow("Amount Paid", data.free ? "Free" : amountNaira)}
          ${detailRow("Reference", h.reference)}
        </table>
      </div>
    </div>

    ${guests.length ? `
    <div style="padding:16px 20px;background:#0d0d0d;border:1px solid #ffffff10;border-radius:8px;margin-bottom:24px;">
      <p style="margin:0 0 8px;color:#808080;font-size:10px;text-transform:uppercase;letter-spacing:0.2em;">Tickets emailed to your guests</p>
      ${guests.map((g) => `<p style="margin:0 0 4px;color:#aaa;font-size:13px;">${g.name} · <span style="color:#808080;">${g.email}</span></p>`).join("")}
      <p style="margin:8px 0 0;color:#808080;font-size:11px;line-height:1.6;">Each guest has their own QR code to show at the entrance.</p>
    </div>` : ""}
    <p style="margin:0 0 8px;color:#808080;font-size:11px;text-align:center;text-transform:uppercase;letter-spacing:0.2em;">Your e-ticket with QR code</p>
    ${ctaButton(`${APP_URL}/tickets/${h.reference}`, "View My Ticket →", accent)}

    ${renderTextHtml(fields.outro, vars, { paragraph: "margin:24px 0 0;color:#808080;font-size:11px;text-align:center;line-height:1.7;", accent })}
  `, preheaderFor(fields, vars), unsubscribe);

  const guestLine = data.guests?.length
    ? `Tickets were also emailed to: ${data.guests.map((g) => `${g.name} (${g.email})`).join(", ")}`
    : "";
  return {
    subject: renderLine(fields.subject, vars),
    html,
    text: isDefaultWording(key, fields)
      ? staff
        ? `Hi ${data.name}, here's your staff pass for ${staff.brandName} at ${data.eventTitle}.
Reference: ${data.reference}
View pass: ${ticketUrl}`
        : `Hi ${data.name}, ${isGuest ? `${data.sentBy} got you a ticket for ${data.eventTitle}.` : `your ticket for ${data.eventTitle} is confirmed.`}\nReference: ${data.reference}\nView ticket: ${ticketUrl}${guestLine ? `\n${guestLine}` : ""}`
      : joinText(
          renderLine(fields.heading, vars),
          plain(fields, "intro", vars),
          `Event: ${data.eventTitle}\nReference: ${data.reference}\nView ticket: ${ticketUrl}${guestLine ? `\n${guestLine}` : ""}`,
          plain(fields, "outro", vars),
        ),
  };
}

export async function sendTicketConfirmationEmail(data: TicketEmailData): Promise<boolean> {
  const unsubscribe = { url: await unsubscribeLinkFor(data.email), transactional: true };
  const fields = await getSiteEmailFields(ticketEmailKey(data));
  return send({ to: data.email, ...renderTicketConfirmationEmail(data, fields, unsubscribe), unsubscribe });
}

// ── Vendors ───────────────────────────────────────────────────────────────────

type VendorAppliedData = { ownerName: string; brandName: string; email: string; categories?: string[] };

export function renderVendorAppliedEmail(
  data: Omit<VendorAppliedData, "email">,
  fields: SiteEmailFields,
  unsubscribe: Unsubscribe,
): Rendered {
  const key = "vendor_applied";
  const accent = "#FFFF00";
  const vars = pickVars(key, { ownerName: data.ownerName, brandName: data.brandName });
  const steps = listItems(fields.steps).map(splitStep);
  const html = baseEmail(accent, `
    ${headingHtml(fields, vars, accent)}
    ${renderTextHtml(fields.intro, vars, { paragraph: "margin:0 0 24px;color:#888;font-size:14px;line-height:1.7;", accent })}

    ${steps.length ? `<!-- Steps -->
    <div style="space-y:12px;">
      ${steps.map((step, i) => `
      <div style="display:flex;gap:16px;margin-bottom:16px;padding:14px 16px;background:#0d0d0d;border-radius:8px;border:1px solid #FFFF0010;">
        <div style="min-width:28px;">
          <span style="color:#FFFF00;font-size:10px;font-weight:900;letter-spacing:0.1em;">${String(i + 1).padStart(2, "0")}</span>
        </div>
        <div>
          <p style="margin:0 0 3px;color:#ddd;font-size:13px;font-weight:700;">${renderInlineHtml(step.title, vars, accent)}</p>
          ${step.text ? `<p style="margin:0;color:#555;font-size:12px;line-height:1.5;">${renderInlineHtml(step.text, vars, accent)}</p>` : ""}
        </div>
      </div>`).join("")}
    </div>` : ""}

    ${renderTextHtml(fields.outro, vars, { paragraph: "margin:24px 0 0;color:#808080;font-size:12px;text-align:center;", accent })}
  `, preheaderFor(fields, vars), unsubscribe);

  return {
    subject: renderLine(fields.subject, vars),
    html,
    text: isDefaultWording(key, fields)
      ? `Hi ${data.ownerName}, your application for ${data.brandName} has been received. We'll reach out closer to the event date.`
      : joinText(
          renderLine(fields.heading, vars),
          plain(fields, "intro", vars),
          steps.map((s, i) => `${i + 1}. ${renderLine(s.title, vars)}${s.text ? ` — ${renderLine(s.text, vars)}` : ""}`).join("\n"),
          plain(fields, "outro", vars),
        ),
  };
}

export async function sendVendorAppliedEmail(data: VendorAppliedData): Promise<boolean> {
  const unsubscribe = { url: await unsubscribeLinkFor(data.email), transactional: true };
  const fields = await getSiteEmailFields("vendor_applied");
  return send({ to: data.email, ...renderVendorAppliedEmail(data, fields, unsubscribe), unsubscribe });
}

type ApprovalEmailData = {
  ownerName: string;
  brandName: string;
  email: string;
  template: VendorEmailTemplate;
  /** The vendor's event. Falls back to VENDOR_APPROVAL_DEFAULTS. */
  eventTitle?: string;
  eventDate?: string; // ISO date string
  venue?: string;
  /** The vendor's own link; the admin preview leaves it out and shows the plain /unsubscribe page */
  unsubscribeUrl?: string;
};

/**
 * Renders a vendor approval email from an editable template (see
 * lib/vendorEmailTemplates.ts). Also used by the admin preview.
 */
export function renderVendorApprovalEmail(data: Omit<ApprovalEmailData, "email">): Rendered {
  const vars: TemplateVars = {
    ownerName: data.ownerName,
    brandName: data.brandName,
    eventTitle: data.eventTitle || VENDOR_APPROVAL_DEFAULTS.eventTitle,
    eventDate: formatOrdinalDate(data.eventDate || VENDOR_APPROVAL_DEFAULTS.eventDate),
    venue: data.venue || VENDOR_APPROVAL_DEFAULTS.venue,
  };
  const accent = "#00FF41";
  const preview = renderVendorLine(data.template.preview, vars);
  const unsubscribe = { url: data.unsubscribeUrl ?? `${APP_URL}/unsubscribe`, transactional: true };
  const html = baseEmail(
    accent,
    `
    ${heading("You've Been Selected!", accent)}
    ${renderBodyHtml(data.template.body, vars, accent)}
    <p style="margin:24px 0 0;color:#808080;font-size:11px;line-height:1.6;">To make sure our emails reach you, please add ${escapeHtml(FROM_EMAIL)} to your contacts. If this landed in spam or promotions, mark it “Not spam”.</p>
  `,
    preview ? escapeHtml(preview) : undefined,
    unsubscribe,
  );
  return {
    subject: renderVendorLine(data.template.subject, vars),
    html,
    text: renderBodyText(data.template.body, vars) + unsubscribeFooterText(unsubscribe),
  };
}

export async function sendVendorApprovalEmail(data: ApprovalEmailData): Promise<boolean> {
  const unsubscribeUrl = await unsubscribeLinkFor(data.email);
  const { subject, html, text } = renderVendorApprovalEmail({ ...data, unsubscribeUrl });
  // The text already ends with the unsubscribe line, so only the headers are added here
  return send({ to: data.email, subject, html, text, headers: broadcastHeaders(unsubscribeUrl) });
}

type VendorStatusData = {
  ownerName: string;
  brandName: string;
  email: string;
  status: "declined" | "revoked";
  reason?: string;
};

export function renderVendorStatusEmail(
  data: Omit<VendorStatusData, "email">,
  fields: SiteEmailFields,
  unsubscribe: Unsubscribe,
): Rendered {
  const isDeclined = data.status === "declined";
  const key = isDeclined ? "vendor_declined" : "vendor_revoked";
  const accent = isDeclined ? "#FF3333" : "#FFFF00";
  const vars = pickVars(key, data);
  const intro = renderTextHtml(fields.intro, vars, { paragraph: "margin:0 0 20px;color:#888;font-size:14px;line-height:1.7;", accent });
  const outro = renderTextHtml(fields.outro, vars, { paragraph: "margin:0 0 24px;color:#666;font-size:13px;line-height:1.7;", accent });

  const bodyContent = isDeclined ? `
    ${intro}
    ${outro}
    ${ctaButton(`${APP_URL}/vendors`, "Learn About Future Editions", "#FF3333")}
  ` : `
    ${intro}
    ${data.reason ? `
    <div style="padding:16px 20px;background:#0d0d0d;border-left:3px solid #FFFF0030;border-radius:4px;margin-bottom:20px;">
      <p style="margin:0 0 6px;color:#808080;font-size:10px;text-transform:uppercase;letter-spacing:0.2em;">Reason</p>
      <p style="margin:0;color:#888;font-size:13px;line-height:1.7;">${escapeHtml(data.reason)}</p>
    </div>` : ""}
    ${outro}
    ${ctaButton(`${APP_URL}/vendors`, "View Vendor Page", "#FFFF00")}
  `;

  const html = baseEmail(accent, `
    ${headingHtml(fields, vars, accent)}
    ${bodyContent}
  `, preheaderFor(fields, vars), unsubscribe);

  let text: string;
  if (isDefaultWording(key, fields)) {
    text = isDeclined
      ? `Hi ${data.ownerName}, unfortunately ${data.brandName} was not selected for this edition.`
      : `Hi ${data.ownerName}, the approval for ${data.brandName} has been revoked.${data.reason ? " Reason: " + data.reason : ""}`;
  } else {
    text = joinText(
      renderLine(fields.heading, vars),
      plain(fields, "intro", vars),
      !isDeclined && !!data.reason && `Reason: ${data.reason}`,
      plain(fields, "outro", vars),
      `${APP_URL}/vendors`,
    );
  }
  return { subject: renderLine(fields.subject, vars), html, text };
}

/** Decline / revoke emails. (Approvals use sendVendorApprovalEmail.) */
export async function sendVendorStatusEmail(data: VendorStatusData): Promise<boolean> {
  const unsubscribe = { url: await unsubscribeLinkFor(data.email), transactional: true };
  const fields = await getSiteEmailFields(data.status === "declined" ? "vendor_declined" : "vendor_revoked");
  return send({ to: data.email, ...renderVendorStatusEmail(data, fields, unsubscribe), unsubscribe });
}

export type StaffPassLinkData = {
  ownerName: string;
  brandName: string;
  email: string;
  eventTitle: string;
  /** e.g. "17th December" */
  eventDateLabel?: string;
  /** e.g. "6:00 PM" — shown in the details box only */
  eventTimeLabel?: string;
  venue?: string;
  priceNaira: number;
  passes: number;
  payer: StaffPassPayer;
  /** The vendor's private /staff-pass/<token> link */
  link: string;
};

export const STAFF_PASS_WHO_PAYS: Record<StaffPassPayer, string> = {
  vendor: "Enter each staff member's name and email, pay once for all of them, and each person gets their own pass by email.",
  staff: "Share the link with your staff: each person enters their own name and email and pays for their own pass.",
};

/** The vendor's staff-pass link email (Admin → Vendors → Staff passes → Email link). */
export function renderStaffPassLinkEmail(
  data: Omit<StaffPassLinkData, "email">,
  fields: SiteEmailFields,
  unsubscribe: Unsubscribe,
): Rendered {
  const key = "vendor_staff_pass_link";
  const accent = "#FFFF00";
  const vars = pickVars(key, {
    ownerName: data.ownerName,
    brandName: data.brandName,
    eventTitle: data.eventTitle,
    eventDate: data.eventDateLabel,
    venue: data.venue,
    price: naira(data.priceNaira),
    passes: String(data.passes),
    whoPays: STAFF_PASS_WHO_PAYS[data.payer],
  });
  const link = escapeHtml(data.link);
  const h = escapeFields({ brandName: data.brandName, eventTitle: data.eventTitle, venue: data.venue ?? "" });
  const when = [data.eventDateLabel, data.eventTimeLabel].filter(Boolean).join(" · ");
  const steps = STAFF_PASS_STEPS[data.payer];
  const moreMailto = escapeHtml(moreStaffPassesMailto(data.brandName, data.eventTitle));

  const html = baseEmail(accent, `
    <div style="text-align:center;margin-bottom:24px;">
      <p style="margin:0 0 10px;color:${accent};font-size:10px;font-weight:700;letter-spacing:0.3em;text-transform:uppercase;">Staff passes · ${h.brandName}</p>
      ${headingHtml(fields, vars, accent)}
      ${renderTextHtml(fields.intro, vars, { paragraph: "margin:12px 0 0;color:#999;font-size:14px;line-height:1.7;", accent })}
    </div>

    <!-- Pass details -->
    <div style="background:#0a0a0a;border:1px solid ${accent}25;border-radius:12px;overflow:hidden;margin-bottom:24px;">
      <div style="height:3px;background:linear-gradient(90deg,transparent,${accent},transparent);"></div>
      <div style="padding:18px 22px 20px;">
        <p style="margin:0;color:#fff;font-size:16px;font-weight:800;">${h.eventTitle}</p>
        ${when || h.venue ? `<p style="margin:4px 0 0;color:#808080;font-size:12px;line-height:1.6;">${escapeHtml(when)}${when && h.venue ? "<br/>" : ""}${h.venue ? `<a href="${escapeHtml(mapsUrl(data.venue ?? ""))}" style="color:#aaa;text-decoration:underline;">${h.venue}</a>` : ""}</p>` : ""}
        <table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:14px;border-top:1px dashed #ffffff18;">
          ${detailRow("Price", `${escapeHtml(naira(data.priceNaira))} <span style="color:#808080;font-weight:400;">per pass</span>`)}
          ${detailRow("Passes", `Up to ${data.passes}`)}
          ${detailRow("Who pays", data.payer === "vendor" ? `${h.brandName}, once for everyone` : "Each staff member")}
          ${detailRow("Entry", "Any time")}
        </table>
      </div>
    </div>

    <!-- How it works -->
    <p style="margin:0 0 10px;color:#808080;font-size:10px;font-weight:700;letter-spacing:0.25em;text-transform:uppercase;">How it works</p>
    <table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-bottom:4px;">
      ${steps
        .map(
          (s, i) => `
      <tr>
        <td valign="top" style="width:30px;padding:0 0 10px;">
          <div style="width:22px;height:22px;border-radius:50%;background:${accent}18;color:${accent};font-size:11px;font-weight:800;line-height:22px;text-align:center;">${i + 1}</div>
        </td>
        <td valign="top" style="padding:2px 0 10px;color:#bbb;font-size:13px;line-height:1.55;">${s}</td>
      </tr>`,
        )
        .join("")}
    </table>

    ${ctaButton(link, "Get Staff Passes →", accent)}
    <p style="margin:12px 0 0;color:#666;font-size:11px;text-align:center;word-break:break-all;">${link}</p>

    <!-- Need more -->
    <div style="margin-top:28px;padding:14px 18px;background:#0d0d0d;border:1px solid #ffffff12;border-radius:10px;">
      <p style="margin:0 0 4px;color:#ddd;font-size:13px;font-weight:700;">Need more passes?</p>
      <p style="margin:0;color:#808080;font-size:12px;line-height:1.6;">If they sell out or more of your staff are coming, email <a href="${moreMailto}" style="color:${accent};text-decoration:underline;">${STAFF_PASS_HELP_EMAIL}</a> to request more. Tell us how many and who they are for. We'll review the request and let you know.</p>
    </div>

    ${renderTextHtml(fields.outro, vars, { paragraph: "margin:20px 0 0;color:#808080;font-size:12px;line-height:1.7;", accent })}
  `, preheaderFor(fields, vars), unsubscribe);
  return {
    subject: renderLine(fields.subject, vars),
    html,
    text: joinText(
      renderLine(fields.heading, vars),
      plain(fields, "intro", vars),
      [
        `Event: ${data.eventTitle}`,
        when && `When: ${when}`,
        data.venue && `Venue: ${data.venue}`,
        `Price: ${naira(data.priceNaira)} per pass`,
        `Passes: up to ${data.passes}`,
        `Who pays: ${data.payer === "vendor" ? `${data.brandName}, once for everyone` : "each staff member"}`,
      ]
        .filter(Boolean)
        .join("\n"),
      steps.map((s, i) => `${i + 1}. ${s.replace(/<[^>]+>/g, "")}`).join("\n"),
      `Get staff passes: ${data.link}`,
      `Need more passes? If they sell out or more of your staff are coming, email ${STAFF_PASS_HELP_EMAIL} to request more. Tell us how many and who they are for. We'll review the request and let you know.`,
      plain(fields, "outro", vars),
    ),
  };
}

/** The "How it works" steps in the staff-pass link email (fixed HTML, no user values). */
const STAFF_PASS_STEPS: Record<StaffPassPayer, string[]> = {
  vendor: [
    "Open your private link below.",
    "Add each staff member's <b style=\"color:#fff;\">full name as on their ID</b> and their email.",
    "Pay once for everyone. Each person gets their own pass with a QR code by email.",
  ],
  staff: [
    "Share your private link below with your staff.",
    "Each person enters their <b style=\"color:#fff;\">full name as on their ID</b> and their email.",
    "They pay for their own pass and get it by email with a QR code.",
  ],
};

const mapsUrl = (venue: string) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(venue)}`;

/**
 * Many vendors' link emails at once (bulk staff passes), through Resend's batch
 * send, 100 per call. Returns which of `list` went (by index). Never throws.
 */
export async function sendStaffPassLinkEmails(list: StaffPassLinkData[]): Promise<boolean[]> {
  const delivered = list.map(() => false);
  const resend = getResend();
  if (!resend) {
    console.error("[resend] RESEND_API_KEY is not set — staff pass link emails not sent:", list.length);
    return delivered;
  }
  const fields = await getSiteEmailFields("vendor_staff_pass_link");
  const emails = await Promise.all(
    list.map(async (data) => {
      const unsubscribe = { url: await unsubscribeLinkFor(data.email), transactional: true };
      const r = renderStaffPassLinkEmail(data, fields, unsubscribe);
      return {
        from: FROM,
        to: data.email,
        subject: r.subject,
        html: r.html,
        text: r.text + unsubscribeFooterText(unsubscribe),
        headers: broadcastHeaders(unsubscribe.url),
      };
    }),
  );
  let sent = 0;
  for (let i = 0; i < emails.length; i += 100) {
    if (i > 0) await new Promise((r) => setTimeout(r, 600)); // stay under Resend's requests-per-second limit
    const chunk = emails.slice(i, i + 100);
    try {
      const { error } = await resend.batch.send(chunk);
      if (error) {
        console.error(`[resend] staff pass link batch starting at ${i} failed:`, error);
        continue;
      }
      chunk.forEach((_, j) => (delivered[i + j] = true));
      sent += chunk.length;
    } catch (err) {
      console.error(`[resend] staff pass link batch starting at ${i} failed:`, err);
    }
  }
  await recordEmailSent("resend", sent);
  return delivered;
}

export async function sendStaffPassLinkEmail(data: StaffPassLinkData): Promise<boolean> {
  const unsubscribe = { url: await unsubscribeLinkFor(data.email), transactional: true };
  const fields = await getSiteEmailFields("vendor_staff_pass_link");
  return send({ to: data.email, ...renderStaffPassLinkEmail(data, fields, unsubscribe), unsubscribe });
}

// ── Newsletter ────────────────────────────────────────────────────────────────

export function renderNewsletterWelcomeEmail(email: string, fields: SiteEmailFields, unsubscribe: Unsubscribe): Rendered {
  const key = "newsletter_welcome";
  const accent = "#FFFF00";
  const vars = pickVars(key, { email });
  const tagline = renderLine(fields.tagline ?? "", vars);
  const signoff = renderLine(fields.signoff ?? "", vars);
  const perks = listItems(fields.perks).map(splitIcon);

  const html = baseEmail(accent, `
    <div style="text-align:center;margin-bottom:28px;">
      ${headingHtml(fields, vars, accent)}
      ${tagline ? `<p style="margin:8px 0 0;color:#555;font-size:13px;">${escapeHtml(tagline)}</p>` : ""}
    </div>

    ${renderTextHtml(fields.intro, vars, { paragraph: "margin:0 0 24px;color:#777;font-size:14px;line-height:1.8;text-align:center;", accent })}

    ${perks.length ? `<!-- Perks -->
    <div style="margin-bottom:28px;">
      ${perks.map(({ icon, text }) => `
      <div style="display:flex;align-items:center;gap:12px;padding:10px 0;border-bottom:1px solid #111;">
        ${icon ? `<span style="font-size:16px;width:24px;text-align:center;">${escapeHtml(icon)}</span>` : ""}
        <span style="color:#888;font-size:13px;">${renderInlineHtml(text, vars, accent)}</span>
      </div>`).join("")}
    </div>` : ""}

    ${ctaButton(`${APP_URL}/event`, "See Upcoming Events →", accent)}

    ${renderTextHtml(fields.outro, vars, { paragraph: "margin:32px 0 4px;color:#555;font-size:13px;text-align:center;line-height:1.8;", accent })}
    ${signoff ? `<p style="margin:0;color:#FFFF00;font-size:13px;font-weight:700;text-align:center;letter-spacing:0.1em;">
      ${escapeHtml(signoff)}
    </p>` : ""}
  `, preheaderFor(fields, vars), unsubscribe);

  return {
    subject: renderLine(fields.subject, vars),
    html,
    text: isDefaultWording(key, fields)
      ? `You're on the Dine At Night list! You'll be first to know about events, tickets, and vendor reveals.\n\nSee upcoming events: ${APP_URL}/event\n\nStay hungry. Stay out late.\n— Dine At Night`
      : joinText(
          renderLine(fields.heading, vars),
          tagline,
          plain(fields, "intro", vars),
          perks.map((p) => `- ${renderLine(p.text, vars)}`).join("\n"),
          `See upcoming events: ${APP_URL}/event`,
          [plain(fields, "outro", vars), signoff].filter(Boolean).join("\n"),
        ),
  };
}

export async function sendNewsletterWelcomeEmail(email: string): Promise<boolean> {
  // A newsletter email, so no "you'll still get your tickets" line
  const unsubscribe = { url: await unsubscribeLinkFor(email), transactional: false };
  const fields = await getSiteEmailFields("newsletter_welcome");
  return send({ to: email, ...renderNewsletterWelcomeEmail(email, fields, unsubscribe), unsubscribe });
}

// ── Shop orders ───────────────────────────────────────────────────────────────

type OrderStatusData = {
  name: string;
  email: string;
  reference: string;
  deliveryStatus: "dispatched" | "delivered" | "returned";
  note?: string;
};

/** Fixed per status: the icon, colour and the Status row's label. */
const ORDER_STATUS = {
  dispatched: { accent: "#FFFF00", icon: "📦", label: "Order Dispatched", status: "Dispatched" },
  delivered: { accent: "#00FF41", icon: "✅", label: "Order Delivered", status: "Delivered" },
  returned: { accent: "#FF3333", icon: "↩️", label: "Order Returned", status: "Returned" },
} as const;

const orderKey = (status: OrderStatusData["deliveryStatus"]): SiteEmailKey => `order_${status}`;

export function renderOrderStatusEmail(
  data: Omit<OrderStatusData, "email">,
  fields: SiteEmailFields,
  unsubscribe: Unsubscribe,
): Rendered {
  const h = escapeFields(data);
  const key = orderKey(data.deliveryStatus);
  const cfg = ORDER_STATUS[data.deliveryStatus];
  const vars = pickVars(key, { name: data.name, orderRef: data.reference, status: cfg.status, note: data.note });

  const html = baseEmail(cfg.accent, `
    <div style="text-align:center;margin-bottom:24px;">
      <div style="font-size:40px;margin-bottom:12px;">${cfg.icon}</div>
      ${headingHtml(fields, vars, cfg.accent)}
    </div>

    ${renderTextHtml(fields.intro, vars, { paragraph: "margin:0 0 24px;color:#777;font-size:14px;line-height:1.7;text-align:center;", accent: cfg.accent })}

    <div style="background:#0a0a0a;border:1px solid ${cfg.accent}20;border-radius:10px;padding:20px 24px;margin-bottom:24px;">
      <table width="100%" cellpadding="0" cellspacing="0" border="0">
        ${detailRow("Reference", h.reference)}
        ${detailRow("Status", cfg.label)}
        ${h.note ? detailRow("Note", h.note) : ""}
      </table>
    </div>

    ${data.deliveryStatus === "returned"
      ? ctaButton(`${APP_URL}/contact`, "Contact Support", cfg.accent)
      : ctaButton(`${APP_URL}/shop`, "Shop More →", cfg.accent)}
  `, preheaderFor(fields, vars), unsubscribe);

  const message = siteEmailDef(key).defaults.intro.replace(/^Hi \{name\}, /, "");
  return {
    subject: renderLine(fields.subject, vars),
    html,
    text: isDefaultWording(key, fields)
      ? `Hi ${data.name}, your order ${data.reference} status: ${cfg.label}. ${message}${data.note ? " Note: " + data.note : ""}`
      : joinText(
          renderLine(fields.heading, vars),
          plain(fields, "intro", vars),
          `Reference: ${data.reference}\nStatus: ${cfg.label}${data.note ? `\nNote: ${data.note}` : ""}`,
        ),
  };
}

export async function sendOrderStatusEmail(data: OrderStatusData): Promise<boolean> {
  const unsubscribe = { url: await unsubscribeLinkFor(data.email), transactional: true };
  const fields = await getSiteEmailFields(orderKey(data.deliveryStatus));
  return send({ to: data.email, ...renderOrderStatusEmail(data, fields, unsubscribe), unsubscribe });
}

// ── Unfinished checkout reminder ──────────────────────────────────────────────

export type CheckoutReminderData = {
  name: string;
  email: string;
  eventTitle: string;
  /** "17th December" */
  eventDateLabel?: string;
  venue?: string;
  ticketType?: string;
  quantity: number;
};

/** Sent by an admin to someone who started a checkout and never paid (lib/checkoutReminder.ts). */
/** The emails for people who didn't finish paying: same layout, different wording */
export type CheckoutFollowUpKey = "ticket_checkout_reminder" | "ticket_payment_failed";

export function renderCheckoutReminderEmail(
  data: Omit<CheckoutReminderData, "email">,
  fields: SiteEmailFields,
  unsubscribe: Unsubscribe,
  key: CheckoutFollowUpKey = "ticket_checkout_reminder",
): Rendered {
  const accent = "#FFFF00";
  const vars = pickVars(key, {
    name: data.name,
    eventTitle: data.eventTitle,
    eventDate: data.eventDateLabel,
    venue: data.venue,
    ticketType: data.ticketType,
    quantity: String(data.quantity),
  });
  const buyUrl = `${APP_URL}/event`;
  const picked = `${data.quantity}× ${escapeHtml(data.ticketType || "Ticket")}`;
  const html = baseEmail(accent, `
    <div style="text-align:center;margin-bottom:28px;">
      ${headingHtml(fields, vars, accent)}
      ${renderTextHtml(fields.intro, vars, { paragraph: "margin:12px 0 0;color:#888;font-size:14px;line-height:1.7;", accent })}
    </div>

    <div style="background:#0a0a0a;border:1px solid #FFFF0025;border-radius:12px;overflow:hidden;">
      <div style="height:3px;background:linear-gradient(90deg,transparent,#FFFF00,transparent);"></div>
      <div style="padding:20px 28px;">
        <table width="100%" cellpadding="0" cellspacing="0" border="0">
          ${detailRow("Event", escapeHtml(data.eventTitle))}
          ${data.eventDateLabel ? detailRow("Date", escapeHtml(data.eventDateLabel)) : ""}
          ${data.venue ? detailRow("Venue", escapeHtml(data.venue)) : ""}
          ${detailRow("You picked", picked)}
        </table>
      </div>
    </div>

    ${ctaButton(buyUrl, "Complete My Purchase →", accent)}
    ${renderTextHtml(fields.outro, vars, { paragraph: "margin:28px 0 0;color:#808080;font-size:13px;line-height:1.7;text-align:center;", nextParagraph: "margin:8px 0 0;color:#808080;font-size:13px;line-height:1.7;text-align:center;", accent })}
  `, preheaderFor(fields, vars), unsubscribe);

  return {
    subject: renderLine(fields.subject, vars),
    html,
    text: joinText(
      renderLine(fields.heading, vars),
      plain(fields, "intro", vars),
      `You picked: ${data.quantity}× ${data.ticketType || "Ticket"} for ${data.eventTitle}${data.eventDateLabel ? `, ${data.eventDateLabel}` : ""}.`,
      `Complete your purchase: ${buyUrl}`,
      plain(fields, "outro", vars),
    ),
  };
}

/** The reminder exactly as `data.email` would get it (saved wording), without sending — for the admin's preview. */
export const previewCheckoutReminderEmail = (data: Omit<CheckoutReminderData, "email">, fields: SiteEmailFields): Rendered =>
  renderCheckoutReminderEmail(data, fields, previewUnsubscribe(true));

/**
 * A follow-up as one person gets it from a bulk send (Email List → Didn't
 * Finish Paying): the plain text carries the unsubscribe footer, and the
 * List-Unsubscribe headers come along, as send() would add them.
 */
export function renderCheckoutFollowUpForSend(
  key: CheckoutFollowUpKey,
  data: Omit<CheckoutReminderData, "email">,
  fields: SiteEmailFields,
  unsubscribeUrl: string,
): Rendered & { headers: Record<string, string> | undefined } {
  const unsubscribe = { url: unsubscribeUrl, transactional: true };
  const r = renderCheckoutReminderEmail(data, fields, unsubscribe, key);
  return { ...r, text: r.text + unsubscribeFooterText(unsubscribe), headers: broadcastHeaders(unsubscribeUrl) };
}

/** A follow-up for the admin to look at first (no real unsubscribe link). */
export const previewCheckoutFollowUp = (key: CheckoutFollowUpKey, data: Omit<CheckoutReminderData, "email">, fields: SiteEmailFields): Rendered =>
  renderCheckoutReminderEmail(data, fields, previewUnsubscribe(true), key);

export async function sendCheckoutReminderEmail(data: CheckoutReminderData): Promise<boolean> {
  const unsubscribe = { url: await unsubscribeLinkFor(data.email), transactional: true };
  const fields = await getSiteEmailFields("ticket_checkout_reminder");
  return send({ to: data.email, ...renderCheckoutReminderEmail(data, fields, unsubscribe), unsubscribe });
}

// ── Admin preview ─────────────────────────────────────────────────────────────

const SAMPLE_TICKET = {
  name: "Ada Okafor",
  eventTitle: VENDOR_APPROVAL_DEFAULTS.eventTitle,
  eventDate: new Date(`${VENDOR_APPROVAL_DEFAULTS.eventDate}T20:00:00+01:00`),
  eventDateLabel: formatOrdinalDate(VENDOR_APPROVAL_DEFAULTS.eventDate),
  venue: VENDOR_APPROVAL_DEFAULTS.venue,
  ticketType: "General Admission",
  quantity: 2,
  amount: 3_400_000,
  reference: "DAN-SAMPLE01",
  entryTime: "8:00 PM – 12:00 AM",
};
const SAMPLE_VENDOR = { ownerName: "Ada Okafor", brandName: "Sample Suya Spot" };

/**
 * Any editable email rendered with sample details and `fields` (saved or being
 * edited) — what the admin page previews. Renders only; never sends.
 */
export function renderSiteEmailPreview(key: SiteEmailKey, fields: SiteEmailFields): Rendered {
  const u = previewUnsubscribe(key !== "newsletter_welcome");
  switch (key) {
    case "vendor_standard":
    case "vendor_mini_market":
      return renderVendorApprovalEmail({
        ...SAMPLE_VENDOR,
        template: { subject: fields.subject ?? "", preview: fields.preview ?? "", body: fields.body ?? "" },
      });
    case "vendor_applied":
      return renderVendorAppliedEmail({ ...SAMPLE_VENDOR, categories: ["Food"] }, fields, u);
    case "vendor_declined":
      return renderVendorStatusEmail({ ...SAMPLE_VENDOR, status: "declined" }, fields, u);
    case "vendor_revoked":
      return renderVendorStatusEmail({ ...SAMPLE_VENDOR, status: "revoked", reason: "Sample reason" }, fields, u);
    case "ticket_confirmation":
      return renderTicketConfirmationEmail(SAMPLE_TICKET, fields, u);
    case "ticket_guest":
      return renderTicketConfirmationEmail(
        { ...SAMPLE_TICKET, name: "Tunde Bello", quantity: 1, amount: 0, reference: "DAN-SAMPLE01-2", sentBy: "Ada Okafor" },
        fields,
        u,
      );
    case "ticket_staff_pass":
      return renderTicketConfirmationEmail(
        {
          ...SAMPLE_TICKET,
          name: "Tunde Bello",
          quantity: 1,
          amount: 1_000_000,
          reference: "DAN-SAMPLE01-2",
          ticketType: undefined,
          entryTime: undefined,
          staffPass: { brandName: SAMPLE_VENDOR.brandName, paidByVendor: true },
        },
        fields,
        u,
      );
    case "vendor_staff_pass_link":
      return renderStaffPassLinkEmail(
        {
          ...SAMPLE_VENDOR,
          eventTitle: SAMPLE_TICKET.eventTitle,
          eventDateLabel: SAMPLE_TICKET.eventDateLabel,
          eventTimeLabel: "8:00 PM",
          venue: SAMPLE_TICKET.venue,
          priceNaira: 10_000,
          passes: 5,
          payer: "vendor",
          link: `${APP_URL}/staff-pass/SAMPLE-LINK`,
        },
        fields,
        u,
      );
    case "newsletter_welcome":
      return renderNewsletterWelcomeEmail("ada@example.com", fields, u);
    case "order_dispatched":
    case "order_delivered":
    case "order_returned":
      return renderOrderStatusEmail(
        {
          name: "Ada Okafor",
          reference: "DAN-M-SAMPLE01",
          deliveryStatus: key.replace("order_", "") as OrderStatusData["deliveryStatus"],
          note: "Sample note",
        },
        fields,
        u,
      );
    case "contact_confirmation":
      return renderContactConfirmationEmail({ name: "Ada Okafor", topic: "General enquiry" }, fields, u);
    case "ticket_checkout_reminder":
    case "ticket_payment_failed":
      return renderCheckoutReminderEmail(
        {
          name: SAMPLE_TICKET.name,
          eventTitle: SAMPLE_TICKET.eventTitle,
          eventDateLabel: SAMPLE_TICKET.eventDateLabel,
          venue: SAMPLE_TICKET.venue,
          ticketType: SAMPLE_TICKET.ticketType,
          quantity: SAMPLE_TICKET.quantity,
        },
        fields,
        u,
        key,
      );
  }
}

// ── Admin-written broadcast (newsletter / approved vendors) ───────────────────
/**
 * One copy of the email admins compose on /admin/subscribers. The real send
 * batches through /api/admin/newsletter; this single-recipient version is for
 * test samples. Every audience gets the recipient's unsubscribe link.
 */
export async function sendBroadcastEmail(data: {
  email: string;
  subject: string;
  /** Rich text (HTML, sanitized by the renderer) — or plain text in `body` */
  bodyHtml?: string;
  body?: string;
  linkUrl?: string;
  linkLabel?: string;
  audience: "subscribers" | "vendors";
}): Promise<boolean> {
  const unsubscribeUrl = await generateUnsubscribeUrl(data.email);
  const { html, text } = renderBroadcastEmail({
    subject: data.subject,
    bodyHtml: data.bodyHtml,
    body: data.body,
    linkUrl: data.linkUrl,
    linkLabel: data.linkLabel,
    unsubscribeUrl,
    audience: data.audience,
  });
  return send({ to: data.email, subject: data.subject, html, text, headers: broadcastHeaders(unsubscribeUrl) });
}
