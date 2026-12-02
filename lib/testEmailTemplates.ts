/**
 * Customer-facing emails that admins can send as samples from /admin/test-emails.
 * Shared by the page (labels) and POST /api/admin/test-email (validation).
 * Samples use the wording saved on Email Templates (lib/siteEmailTemplates.ts).
 */
export const TEST_EMAIL_TEMPLATES = [
  { key: "vendor-approved", label: "Vendor — selected (Standard stall)", group: "Vendors" },
  { key: "vendor-mini-market", label: "Vendor — selected (Mini Market)", group: "Vendors" },
  { key: "vendor-declined", label: "Vendor — not selected (also sent when you revoke)", group: "Vendors" },
  { key: "vendor-revoked", label: "Vendor — approval revoked (older email)", group: "Vendors" },
  { key: "vendor-applied", label: "Vendor — application received", group: "Vendors" },
  { key: "vendor-broadcast", label: "Vendor — message to all approved vendors", group: "Vendors" },
  { key: "ticket-confirmation", label: "Ticket — confirmation (creates a scannable test ticket)", group: "Tickets & shop" },
  { key: "ticket-group", label: "Tickets — sent to different emails (buyer + 2 guests, 3 emails)", group: "Tickets & shop" },
  { key: "order-dispatched", label: "Shop order — dispatched", group: "Tickets & shop" },
  { key: "order-delivered", label: "Shop order — delivered", group: "Tickets & shop" },
  { key: "order-returned", label: "Shop order — returned", group: "Tickets & shop" },
  { key: "contact-confirmation", label: "Contact form — message received", group: "Other" },
  { key: "newsletter-welcome", label: "Newsletter — welcome", group: "Other" },
  { key: "newsletter-broadcast", label: "Newsletter — message to the email list (headings, list, quote, picture, button)", group: "Other" },
] as const;

export type TestEmailTemplate = (typeof TEST_EMAIL_TEMPLATES)[number]["key"];

export function isTestEmailTemplate(value: unknown): value is TestEmailTemplate {
  return TEST_EMAIL_TEMPLATES.some((t) => t.key === value);
}
