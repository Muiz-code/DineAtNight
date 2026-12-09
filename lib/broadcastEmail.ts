/**
 * The email admins write themselves on /admin/subscribers — a newsletter, or a
 * message to every approved vendor. Shared by POST /api/admin/newsletter (real
 * sends), /api/admin/newsletter/preview and POST /api/admin/test-email
 * (samples), so a preview or test looks exactly like the real thing.
 *
 * Layout: a 600px dark card — logo header, eyebrow + big heading, the body,
 * a pill button, a "Stay hungry. Stay out late." strip and a centred footer.
 * Table-based with inline styles only (plus a small <style> for phones that
 * clients without support just ignore), so it holds up in Gmail, Outlook and
 * Apple Mail.
 */

import {
  emailHtmlToText,
  plainTextToEmailHtml,
  sanitizeEmailHtml,
  styleEmailHtml,
  type EmailTheme,
} from "./emailHtml";

const APP_URL = (process.env.NEXT_PUBLIC_APP_URL ?? "https://dineatnight.com").replace(/\/$/, "");

// Same as escapeHtml in lib/resend.ts — that file imports this one, so importing it back would be circular
function escapeHtmlText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

export const VENDOR_FOOTER_NOTE = "You're receiving this because you're an approved Dine At Night vendor.";

/** Dine At Night palette, as solid colours (Outlook ignores rgba) */
const C = {
  page: "#000000",
  card: "#0B0B0B",
  cardAlt: "#141414",
  border: "#262626",
  accent: "#FFFF00",
  ink: "#000000",
  heading: "#FFFFFF",
  text: "#CCCCCC",
  textDim: "#999999",
  muted: "#808080",
} as const;
const F = "Arial,Helvetica,sans-serif";

export const BROADCAST_THEME: EmailTheme = {
  font: F,
  heading: C.heading,
  text: C.text,
  textDim: C.textDim,
  accent: C.accent,
  border: C.border,
};

/** Hosted on the site (public/email/logo.png, 240×145), shown at 120×72 */
const LOGO_URL = `${APP_URL}/email/logo.png`;

export interface BroadcastEmailInput {
  subject: string;
  /** Rich text from the editor (HTML). Sanitized here, whatever the caller did. */
  bodyHtml?: string;
  /** Older sends (and the vendor test sample) are plain text — used when bodyHtml is absent */
  body?: string;
  linkUrl?: string;
  linkLabel?: string;
  /**
   * The recipient's own unsubscribe link (generateUnsubscribeUrl in
   * lib/resend.ts). Every send carries one: newsletters, vendor messages and
   * "Send a copy to" copies alike (/api/unsubscribe adds the address to
   * suppressed_emails, which the Email List and the campaign queue skip).
   * Previews pass the plain /unsubscribe page. null leaves the link out.
   */
  unsubscribeUrl: string | null;
  /** Who the email is for (default subscribers). Vendor sends also say why they got it. */
  audience?: "subscribers" | "vendors" | "checkouts" | "typed";
}

/**
 * List-Unsubscribe headers for the recipient's link (Gmail/Yahoo one-click
 * unsubscribe, RFC 8058). Every email to a customer or vendor carries them,
 * not just broadcasts (see lib/resend.ts).
 */
export function broadcastHeaders(unsubscribeUrl: string | null): Record<string, string> | undefined {
  return unsubscribeUrl
    ? { "List-Unsubscribe": `<${unsubscribeUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" }
    : undefined;
}

/**
 * The body as it's stored and sent: sanitized HTML plus its plain-text
 * version. Rich text wins; old plain-text bodies are escaped into paragraphs.
 */
export function prepareBroadcastBody({ bodyHtml, body }: { bodyHtml?: string; body?: string }): {
  html: string;
  text: string;
} {
  const html = typeof bodyHtml === "string" && bodyHtml.trim()
    ? sanitizeEmailHtml(bodyHtml)
    : sanitizeEmailHtml(plainTextToEmailHtml(typeof body === "string" ? body : ""));
  return { html, text: emailHtmlToText(html) };
}

/** Only http(s) links become the button; anything else is dropped. */
function safeLink(url: string | undefined): string {
  const u = (url ?? "").trim();
  return /^https?:\/\/[^\s"<>]+$/i.test(u) ? u : "";
}

export function renderBroadcastEmail({ subject, bodyHtml, body, linkUrl, linkLabel, unsubscribeUrl, audience }: BroadcastEmailInput): {
  html: string;
  text: string;
} {
  const forVendors = audience === "vendors";
  const content = prepareBroadcastBody({ bodyHtml, body });
  const sub = escapeHtmlText(subject);
  const link = safeLink(linkUrl);
  const label = escapeHtmlText(linkLabel?.trim() || "View Now");
  const preheader = escapeHtmlText(content.text.replace(/\s+/g, " ").slice(0, 140));
  const eyebrow = forVendors ? "For our vendors" : "Nigeria's first night food market";

  const cta = link
    ? `<tr>
          <td class="px" style="padding:8px 32px 36px 32px;">
            <table role="presentation" cellspacing="0" cellpadding="0" border="0">
              <tr>
                <td align="center" bgcolor="${C.accent}" style="background:${C.accent};border-radius:999px;">
                  <a href="${escapeHtmlText(link)}" target="_blank" style="display:inline-block;padding:14px 30px;font-family:${F};font-size:14px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:${C.ink};text-decoration:none;border-radius:999px;">${label} &rarr;</a>
                </td>
              </tr>
            </table>
          </td>
        </tr>`
    : `<tr><td style="padding:0 0 20px 0;font-size:1px;line-height:1px;">&nbsp;</td></tr>`;

  const footerLinks = [
    ...(unsubscribeUrl ? [`<a href="${escapeHtmlText(unsubscribeUrl)}" style="color:${C.muted};text-decoration:underline;">Unsubscribe</a>`] : []),
    `<a href="${APP_URL}/terms" style="color:${C.muted};text-decoration:underline;">Terms</a>`,
  ].join(" &nbsp;&middot;&nbsp; ");

  const html = `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="X-UA-Compatible" content="IE=edge" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="dark" />
  <meta name="supported-color-schemes" content="dark" />
  <meta name="x-apple-disable-message-reformatting" />
  <title>${sub}</title>
  <style>
    body, table, td, a { -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; }
    table, td { mso-table-lspace: 0pt; mso-table-rspace: 0pt; }
    img { -ms-interpolation-mode: bicubic; border: 0; height: auto; line-height: 100%; outline: none; text-decoration: none; }
    @media only screen and (max-width: 620px) {
      .container { width: 100% !important; max-width: 100% !important; border-radius: 0 !important; }
      .px { padding-left: 20px !important; padding-right: 20px !important; }
      .h1 { font-size: 26px !important; line-height: 1.2 !important; }
    }
  </style>
</head>
<body style="margin:0;padding:0;background:${C.page};font-family:${F};color:${C.text};-webkit-font-smoothing:antialiased;">
  <div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:${C.page};">${preheader}</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="${C.page}" style="background:${C.page};">
    <tr>
      <td align="center" style="padding:24px 12px;">
        <table role="presentation" class="container" width="600" cellspacing="0" cellpadding="0" border="0" bgcolor="${C.card}" style="width:600px;max-width:600px;background:${C.card};border:1px solid ${C.border};border-radius:18px;overflow:hidden;">

          <!-- Header -->
          <tr>
            <td align="center" bgcolor="${C.page}" style="background:${C.page};padding:22px 32px;border-bottom:1px solid ${C.border};">
              <a href="${APP_URL}" target="_blank" style="text-decoration:none;">
                <img src="${LOGO_URL}" alt="DINE AT NIGHT" width="120" height="72" style="display:block;width:120px;height:72px;border:0;outline:none;text-decoration:none;color:${C.accent};font-family:${F};font-size:16px;font-weight:700;letter-spacing:3px;" />
              </a>
            </td>
          </tr>

          <!-- Heading -->
          <tr>
            <td class="px" style="padding:40px 32px 8px 32px;">
              <p style="margin:0 0 14px 0;color:${C.accent};font-family:${F};font-size:11px;font-weight:700;letter-spacing:2px;text-transform:uppercase;">${eyebrow}</p>
              <h1 class="h1" style="margin:0 0 8px 0;color:${C.heading};font-family:${F};font-size:30px;line-height:1.15;font-weight:800;letter-spacing:-0.5px;">${sub}</h1>
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td class="px" style="padding:16px 32px 4px 32px;font-family:${F};font-size:16px;line-height:1.6;color:${C.text};">
              ${styleEmailHtml(content.html, BROADCAST_THEME)}
            </td>
          </tr>

          ${cta}

          <!-- Sign-off -->
          <tr>
            <td align="center" bgcolor="${C.cardAlt}" style="background:${C.cardAlt};padding:22px 32px;">
              <p style="margin:0;color:${C.text};font-family:Georgia,'Times New Roman',serif;font-style:italic;font-size:15px;line-height:1.4;">Stay hungry. <span style="color:${C.accent};">Stay out late.</span></p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td align="center" style="padding:28px 32px 32px 32px;">
              <p style="margin:0 0 8px 0;font-family:${F};font-size:12px;line-height:1.7;color:${C.muted};"><strong style="color:${C.text};">Dine At Night</strong> &nbsp;&middot;&nbsp; Lagos, Nigeria</p>
              <p style="margin:0 0 14px 0;font-family:${F};font-size:12px;"><a href="${APP_URL}" target="_blank" style="color:${C.accent};text-decoration:none;font-weight:700;">${APP_URL.replace(/^https?:\/\//, "")}</a></p>
              ${forVendors ? `<p style="margin:0 0 14px 0;font-family:${F};font-size:12px;line-height:1.7;color:${C.muted};">${VENDOR_FOOTER_NOTE}</p>` : ""}
              <p style="margin:0;font-family:${F};font-size:10px;letter-spacing:1.5px;text-transform:uppercase;color:${C.muted};">${footerLinks}</p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const text =
    `${subject}\n\n${content.text}${link ? `\n\n${linkLabel?.trim() || "View"}: ${link}` : ""}\n\nStay hungry. Stay out late.\n— Dine At Night\n\n---\nDine At Night · ${APP_URL}` +
    (forVendors ? `\n\n${VENDOR_FOOTER_NOTE}` : "") +
    (unsubscribeUrl ? `\n\nUnsubscribe: ${unsubscribeUrl}` : "");

  return { html, text };
}
