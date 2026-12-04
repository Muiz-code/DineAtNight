import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeFirestore } from "./fakeFirestore";

let fake: ReturnType<typeof createFakeFirestore>;
const sent: { to: string; subject: string; html: string; text: string }[] = [];

vi.mock("@/lib/firebase-admin", () => ({ adminDb: () => fake.db }));
vi.mock("resend", () => ({
  Resend: class {
    emails = { send: async (m: { to: string; subject: string; html: string; text: string }) => { sent.push(m); return { error: null }; } };
  },
}));
process.env.RESEND_API_KEY = "test";

const { reminderTarget, previewCheckoutReminder, sendCheckoutReminder } = await import("@/lib/checkoutReminder");
const { renderSiteEmailPreview } = await import("@/lib/resend");
const { defaultFields } = await import("@/lib/siteEmailTemplates");

const NOW = Date.parse("2026-12-04T12:00:00+01:00");
const ts = (iso: string) => ({ seconds: Date.parse(iso) / 1000, toDate: () => new Date(iso) });

beforeEach(() => {
  sent.length = 0;
  fake = createFakeFirestore({
    "events/ev": { title: "Dine At Night - Edition 2", status: "active", venue: "Muri Okunola Park", date: ts("2026-12-17T17:00:00+01:00") },
    "events/old": { title: "Old night", status: "ended", date: ts("2026-04-06T18:00:00+01:00") },
    // Bukunmi never finished
    "tickets/P1": { reference: "P1", eventId: "ev", eventTitle: "DAN", name: "Bukunmi", email: "Bukunmi@Mail.com", status: "pending", quantity: 1, ticketType: "After Dark Pass", amount: 1_700_000, reservationExpiresAt: NOW - 60_000 },
    // Victoria gave up once, then paid (email typed in another case)
    "tickets/P2": { reference: "P2", eventId: "ev", name: "Victoria", email: "vic@mail.com", status: "pending", quantity: 1, ticketType: "After Dark Pass", reservationExpiresAt: NOW - 60_000 },
    "tickets/PAID": { reference: "PAID", eventId: "ev", name: "Victoria", email: "vic@mail.com", status: "paid", quantity: 1 },
    // Still on the Paystack page
    "tickets/P3": { reference: "P3", eventId: "ev", name: "Zed", email: "zed@mail.com", status: "pending", quantity: 2, reservationExpiresAt: NOW + 5 * 60_000 },
    "tickets/REVIEW": { reference: "REVIEW", eventId: "ev", name: "Rev", email: "rev@mail.com", status: "pending", paymentReview: true, quantity: 1 },
    "tickets/OLD": { reference: "OLD", eventId: "old", name: "Ola", email: "ola@mail.com", status: "pending", quantity: 1, reservationExpiresAt: 1 },
  });
});

describe("checkout reminders", () => {
  it("is ready for someone who never paid, with what they picked", async () => {
    const r = await reminderTarget("P1", NOW);
    expect(r).toMatchObject({
      ok: true,
      reminderSentAt: null,
      data: { name: "Bukunmi", email: "Bukunmi@Mail.com", eventTitle: "Dine At Night - Edition 2", eventDateLabel: "17th December", ticketType: "After Dark Pass", quantity: 1 },
    });
  });

  it("refuses when there's nothing to remind about", async () => {
    expect(await reminderTarget("P2", NOW)).toEqual({ ok: false, error: "They've already bought a ticket for this event." });
    expect(await reminderTarget("P3", NOW)).toEqual({ ok: false, error: "They're still checking out right now." });
    expect(await reminderTarget("REVIEW", NOW)).toMatchObject({ ok: false });
    expect(await reminderTarget("PAID", NOW)).toMatchObject({ ok: false });
    expect(await reminderTarget("OLD", NOW)).toEqual({ ok: false, error: "Tickets for this event aren't on sale any more." });
    expect(await reminderTarget("NOPE", NOW)).toEqual({ ok: false, error: "This checkout wasn't found." });
  });

  it("previews the email without sending it", async () => {
    const p = await previewCheckoutReminder("P1");
    expect(p).toMatchObject({ ok: true, to: "Bukunmi@Mail.com", subject: "Your Dine At Night - Edition 2 tickets are waiting | Dine At Night" });
    if (!p.ok) throw new Error("expected a preview");
    expect(p.html).toContain("Hi Bukunmi");
    expect(p.html).toContain("1× After Dark Pass");
    expect(p.html).toContain("/event");
    expect(sent).toHaveLength(0);
  });

  it("uses the saved wording", async () => {
    fake.store.set("email_templates/ticket_checkout_reminder", { ...defaultFields("ticket_checkout_reminder"), heading: "Come back, {name}!" });
    const p = await previewCheckoutReminder("P1");
    if (!p.ok) throw new Error("expected a preview");
    expect(p.html).toContain("Come back, Bukunmi!");
  });

  it("sends it and notes when", async () => {
    const r = await sendCheckoutReminder("P1", "admin@dan.com");
    expect(r).toMatchObject({ ok: true, sentTo: "Bukunmi@Mail.com" });
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain("Complete your purchase:");
    expect(fake.store.get("tickets/P1")).toMatchObject({ status: "pending", reminderSentBy: "admin@dan.com", reminderSentAt: expect.any(Number) });
    expect(await sendCheckoutReminder("P2", "admin@dan.com")).toMatchObject({ ok: false });
    expect(sent).toHaveLength(1);
  });

  it("has a sample on the email templates page", () => {
    const { subject, html } = renderSiteEmailPreview("ticket_checkout_reminder", defaultFields("ticket_checkout_reminder"));
    expect(subject).toContain("tickets are waiting");
    expect(html).toContain("Complete My Purchase");
  });
});
