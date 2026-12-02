import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeFirestore } from "./fakeFirestore";

// ── Mocks: nothing here reaches Resend or Firestore ─────────────────────────
const resendApi = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("resend", () => ({
  Resend: vi.fn(() => ({ emails: { send: resendApi.send } })),
}));
// Only the daily email counter (lib/emailQuota.ts) touches Firestore here
let fake = createFakeFirestore();
const fbAdmin = vi.hoisted(() => ({ adminDb: vi.fn() }));
vi.mock("@/lib/firebase-admin", () => fbAdmin);

vi.stubEnv("SESSION_SECRET", "test-secret-for-unsubscribe-links");

const mail = await import("@/lib/resend");
const { DEFAULT_VENDOR_TEMPLATES } = await import("@/lib/vendorEmailTemplates");

type Sent = { to: string | string[]; html: string; text: string; headers?: Record<string, string> };
const lastSent = (): Sent => resendApi.send.mock.calls.at(-1)![0];

beforeEach(() => {
  resendApi.send.mockReset();
  resendApi.send.mockResolvedValue({ data: { id: "e1" }, error: null });
  fake = createFakeFirestore();
  fbAdmin.adminDb.mockImplementation(() => fake.db);
});

/** The address's own signed link, as /api/unsubscribe expects it */
async function linkFor(email: string) {
  const url = await mail.generateUnsubscribeUrl(email);
  expect(url).toMatch(/\/api\/unsubscribe\?email=.+&token=[0-9a-f]{64}$/);
  return url;
}

function expectUnsubscribe(sent: Sent, email: string, url: string, transactional: boolean) {
  expect(sent.to).toBe(email);
  expect(sent.html).toContain(`${mail.UNSUBSCRIBE_PROMPT.replace("'", "&#39;")} <a href="${url.replace(/&/g, "&amp;")}"`);
  expect(sent.text).toContain(`${mail.UNSUBSCRIBE_PROMPT} Unsubscribe: ${url}`);
  expect(sent.headers).toEqual({ "List-Unsubscribe": `<${url}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
  const note = mail.STILL_GET_NOTE.replace("'", "&#39;");
  if (transactional) {
    expect(sent.html).toContain(note);
    expect(sent.text).toContain(mail.STILL_GET_NOTE);
  } else {
    expect(sent.html).not.toContain(note);
  }
}

describe("every email to a customer or vendor has an unsubscribe link", () => {
  const email = "ada@x.com";

  it("ticket confirmation (buyer and guest copies)", async () => {
    const url = await linkFor(email);
    await mail.sendTicketConfirmationEmail({ name: "Ada", email, eventTitle: "DAN 3", quantity: 1, amount: 500000, reference: "R1" });
    expectUnsubscribe(lastSent(), email, url, true);
    await mail.sendTicketConfirmationEmail({ name: "Bo", email: "bo@x.com", eventTitle: "DAN 3", quantity: 1, amount: 0, reference: "R1-2", sentBy: "Ada" });
    expectUnsubscribe(lastSent(), "bo@x.com", await linkFor("bo@x.com"), true);
  });

  it("vendor emails: application received, selected, declined and revoked", async () => {
    const url = await linkFor(email);
    const vendor = { ownerName: "Ada", brandName: "Suya Spot", email };
    await mail.sendVendorAppliedEmail(vendor);
    expectUnsubscribe(lastSent(), email, url, true);
    await mail.sendVendorApprovalEmail({ ...vendor, template: DEFAULT_VENDOR_TEMPLATES.standard });
    expectUnsubscribe(lastSent(), email, url, true);
    await mail.sendVendorStatusEmail({ ...vendor, status: "declined" });
    expectUnsubscribe(lastSent(), email, url, true);
    await mail.sendVendorStatusEmail({ ...vendor, status: "revoked", reason: "x" });
    expectUnsubscribe(lastSent(), email, url, true);
  });

  it("shop order updates and the contact form receipt", async () => {
    const url = await linkFor(email);
    for (const deliveryStatus of ["dispatched", "delivered", "returned"] as const) {
      await mail.sendOrderStatusEmail({ name: "Ada", email, reference: "M1", deliveryStatus });
      expectUnsubscribe(lastSent(), email, url, true);
    }
    await mail.sendContactConfirmationEmail({ name: "Ada", email, topic: "Hi" });
    expectUnsubscribe(lastSent(), email, url, true);
  });

  it("newsletter welcome (a marketing email: no tickets note, one link only)", async () => {
    const url = await linkFor(email);
    await mail.sendNewsletterWelcomeEmail(email);
    const sent = lastSent();
    expectUnsubscribe(sent, email, url, false);
    expect(sent.html.match(/>Unsubscribe<\/a>/g)).toHaveLength(1);
  });

  it("broadcast samples, vendors included", async () => {
    const url = await linkFor(email);
    await mail.sendBroadcastEmail({ email, subject: "s", body: "b", audience: "vendors" });
    const sent = lastSent();
    expect(sent.headers?.["List-Unsubscribe"]).toBe(`<${url}>`);
    expect(sent.html).toContain("approved Dine At Night vendor");
    expect(sent.text).toContain(`Unsubscribe: ${url}`);
  });

  it("the admin preview of the vendor email shows the plain unsubscribe page", () => {
    const { html, text } = mail.renderVendorApprovalEmail({ ownerName: "Ada", brandName: "S", template: DEFAULT_VENDOR_TEMPLATES.standard });
    expect(html).toMatch(/<a href="https:\/\/[^"]+\/unsubscribe"[^>]*>Unsubscribe<\/a>/);
    expect(text).toMatch(/Unsubscribe: https:\/\/\S+\/unsubscribe$/m);
  });
});

describe("emails to the admin team have no unsubscribe link", () => {
  it("contact, vendor application and testimonial notifications", async () => {
    await mail.notifyAdminContact({ name: "Ada", email: "ada@x.com", topic: "Hi", message: "m" });
    await mail.notifyAdminVendorApplied({ ownerName: "Ada", brandName: "S", email: "ada@x.com" });
    await mail.notifyAdminTestimonial({ name: "Ada", type: "user", quote: "q" });
    expect(resendApi.send).toHaveBeenCalledTimes(3);
    for (const [sent] of resendApi.send.mock.calls as [Sent][]) {
      expect(sent.html).not.toContain("Unsubscribe");
      expect(sent.text).not.toContain("Unsubscribe");
      expect(sent.headers).toBeUndefined();
    }
  });
});

describe("unsubscribing never stops tickets or other transactional emails", () => {
  it("a ticket and a vendor decision still go to an address on the unsubscribed list", async () => {
    fake.store.set("suppressed_emails/ada@x.com", { reason: "unsubscribed" });
    expect(
      await mail.sendTicketConfirmationEmail({ name: "Ada", email: "ada@x.com", eventTitle: "DAN 3", quantity: 1, amount: 0, reference: "R1" }),
    ).toBe(true);
    expect(await mail.sendVendorStatusEmail({ ownerName: "Ada", brandName: "S", email: "ada@x.com", status: "declined" })).toBe(true);
    expect(resendApi.send).toHaveBeenCalledTimes(2);
  });

  it("still sends when the unsubscribe link can't be signed", async () => {
    vi.stubEnv("SESSION_SECRET", "");
    try {
      await mail.sendTicketConfirmationEmail({ name: "Ada", email: "ada@x.com", eventTitle: "DAN 3", quantity: 1, amount: 0, reference: "R1" });
      expect(resendApi.send).toHaveBeenCalledTimes(1);
      expect(lastSent().html).toMatch(/<a href="https:\/\/[^"]+\/unsubscribe"/);
    } finally {
      vi.stubEnv("SESSION_SECRET", "test-secret-for-unsubscribe-links");
    }
  });
});
