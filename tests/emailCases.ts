/**
 * Sample data for every editable customer/vendor email, and a normaliser that
 * reduces an email's HTML to what the reader sees (text + link targets).
 * tests/fixtures/emailsToday.json holds these cases as the emails rendered
 * before their wording became editable; siteEmailTemplates.test.ts checks the
 * defaults still produce the same subject, plain text and visible text.
 */

export const EMAIL_CASES = {
  contact: { fn: "sendContactConfirmationEmail", args: [{ name: "Ada <b>", email: "ada@x.com", topic: 'Tickets & "VIP"' }] },
  ticketBuyer: {
    fn: "sendTicketConfirmationEmail",
    args: [{ name: "Ada", email: "ada@x.com", eventTitle: "DAN 3", eventDate: new Date("2026-12-17T19:00:00Z"), quantity: 2, amount: 3400000, reference: "R1", entryTime: "8:00 PM – 12:00 AM" }],
  },
  ticketBuyerGuestsFree: {
    fn: "sendTicketConfirmationEmail",
    args: [{ name: "Bo", email: "bo@x.com", eventTitle: "DAN 3", quantity: 1, amount: 0, reference: "R2", guests: [{ name: "Cy", email: "cy@x.com" }, { name: "Di <i>", email: "di@x.com" }], free: true }],
  },
  ticketGuest: {
    fn: "sendTicketConfirmationEmail",
    args: [{ name: "Cy", email: "cy@x.com", eventTitle: "DAN 3", quantity: 1, amount: 0, reference: "R2-2", sentBy: "Bo & Co" }],
  },
  vendorApplied: { fn: "sendVendorAppliedEmail", args: [{ ownerName: "Ada", brandName: "Suya <Spot>", email: "ada@x.com", categories: ["Food"] }] },
  vendorDeclined: { fn: "sendVendorStatusEmail", args: [{ ownerName: "Ada", brandName: "Suya Spot", email: "ada@x.com", status: "declined", reason: "Full" }] },
  vendorRevoked: { fn: "sendVendorStatusEmail", args: [{ ownerName: "Ada", brandName: "Suya Spot", email: "ada@x.com", status: "revoked", reason: "Late <payment>" }] },
  vendorRevokedNoReason: { fn: "sendVendorStatusEmail", args: [{ ownerName: "Ada", brandName: "Suya Spot", email: "ada@x.com", status: "revoked" }] },
  welcome: { fn: "sendNewsletterWelcomeEmail", args: ["ada@x.com"] },
  orderDispatched: { fn: "sendOrderStatusEmail", args: [{ name: "Ada", email: "ada@x.com", reference: "M1", deliveryStatus: "dispatched", note: "GIG <tracking>" }] },
  orderDelivered: { fn: "sendOrderStatusEmail", args: [{ name: "Ada", email: "ada@x.com", reference: "M1", deliveryStatus: "delivered" }] },
  orderReturned: { fn: "sendOrderStatusEmail", args: [{ name: "Ada", email: "ada@x.com", reference: "M1", deliveryStatus: "returned" }] },
} as const;

export type EmailCase = keyof typeof EMAIL_CASES;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", ldquo: "“", rdquo: "”" };

/** What a reader sees: tags and comments removed, entities decoded, whitespace collapsed. */
export function visibleText(html: string): string {
  return html
    .replace(/<head>[\s\S]*?<\/head>/, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(amp|lt|gt|quot|#39|ldquo|rdquo);/g, (_, e: string) => ENTITIES[e])
    .replace(/\s+/g, " ")
    .replace(/ ([.,!?])/g, "$1")
    .trim();
}

/** Every link target, in order. */
export const hrefs = (html: string) => Array.from(html.matchAll(/href="([^"]*)"/g), (m) => m[1]);
