import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createFakeFirestore } from "./fakeFirestore";

// ── Mocks: nothing here reaches Firestore, Resend, Mailjet or Paystack ─────────
let fake = createFakeFirestore();
const fbAdmin = vi.hoisted(() => ({ adminDb: vi.fn(), getStorageFileInfo: vi.fn(), downloadStorageFile: vi.fn() }));
vi.mock("@/lib/firebase-admin", () => fbAdmin);

const resendApi = vi.hoisted(() => ({ send: vi.fn(), batchSend: vi.fn() }));
vi.mock("resend", () => ({
  Resend: vi.fn(() => ({ emails: { send: resendApi.send }, batch: { send: resendApi.batchSend } })),
}));

const session = vi.hoisted(() => ({ getAdminEmail: vi.fn() }));
vi.mock("@/lib/session", async (orig) => ({ ...(await orig<typeof import("@/lib/session")>()), ...session }));
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: () => {} }));

const { listUnpaidCheckouts } = await import("@/lib/unpaidCheckouts");
const { POST: createRoute } = await import("@/app/api/admin/newsletter/campaigns/route");
const { GET: listRoute } = await import("@/app/api/admin/newsletter/checkouts/route");
const { POST: previewRoute } = await import("@/app/api/admin/newsletter/checkouts/preview/route");
const sender = await import("@/lib/newsletterSender");

const NOW = Date.now();
const ts = (ms: number) => ({ seconds: ms / 1000, toDate: () => new Date(ms) });
const EVENT_AT = NOW + 8 * 24 * 3_600_000;

type MjMessage = { To: { Email: string }[]; Subject: string; HTMLPart: string; TextPart: string };
let mailjet: MjMessage[] = [];
let paystackFailed: string[] = [];
let paystackDown = false;

function fetchMock() {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (u.startsWith("https://api.paystack.co/transaction")) {
      if (paystackDown) return new Response(JSON.stringify({ status: false, message: "down" }), { status: 500 });
      expect(u).toContain("status=failed");
      return new Response(JSON.stringify({ status: true, data: paystackFailed.map((reference) => ({ reference, status: "failed" })), meta: { pageCount: 1 } }), { status: 200 });
    }
    if (u.startsWith("https://api.mailjet.com/v3.1/send")) {
      const body = JSON.parse(String(init?.body));
      mailjet.push(...body.Messages);
      return new Response(JSON.stringify({ Messages: body.Messages.map((m: MjMessage) => ({ Status: "success", To: [{ Email: m.To[0].Email }] })) }), { status: 200 });
    }
    throw new Error(`unexpected fetch ${u}`);
  });
}

const req = (url: string, body?: unknown) =>
  new NextRequest(`https://dineatnight.com${url}`, body === undefined ? undefined : { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });

beforeEach(() => {
  vi.clearAllMocks();
  mailjet = [];
  paystackFailed = ["F1"];
  paystackDown = false;
  vi.stubGlobal("fetch", fetchMock());
  vi.stubEnv("PAYSTACK_SECRET_KEY", "sk_test_x");
  vi.stubEnv("MAILJET_API_KEY", "mj");
  vi.stubEnv("MAILJET_SECRET_KEY", "mjs");
  session.getAdminEmail.mockResolvedValue("admin@dineatnight.com");
  fake = createFakeFirestore({
    "events/ev": { title: "Dine At Night - Edition 2", status: "active", venue: "Federal Palace Hotel", date: ts(EVENT_AT) },
    "events/old": { title: "Old night", status: "ended", date: ts(NOW - 200 * 24 * 3_600_000) },
    // Tolu's card was declined (Paystack lists F1 as failed)
    "tickets/F1": { eventId: "ev", eventTitle: "DAN", name: "Tolu", email: "Tolu@Mail.com", status: "pending", quantity: 2, ticketType: "VIP", amount: 10_000_000, purchasedAt: NOW - 3_600_000, reservationExpiresAt: NOW - 60_000 },
    // Kemi tried twice and left both times; the later one is shown
    "tickets/A1": { eventId: "ev", name: "Kemi", email: "kemi@mail.com", status: "pending", quantity: 1, ticketType: "Night Market Pass", amount: 1_450_000, purchasedAt: NOW - 7_200_000, reservationExpiresAt: NOW - 60_000, reminderSentAt: NOW - 86_400_000 },
    "tickets/A2": { eventId: "ev", name: "Kemi O", email: "KEMI@mail.com", status: "pending", quantity: 2, ticketType: "After Dark Pass", amount: 3_400_000, purchasedAt: NOW - 600_000, reservationExpiresAt: NOW - 60_000 },
    // Victoria left once, then paid
    "tickets/V1": { eventId: "ev", name: "Victoria", email: "vic@mail.com", status: "pending", quantity: 1, purchasedAt: NOW - 600_000, reservationExpiresAt: NOW - 60_000 },
    "tickets/VPAID": { eventId: "ev", name: "Victoria", email: "vic@mail.com", status: "paid", quantity: 1 },
    // Still on the Paystack page / held for review / old event / unsubscribed
    "tickets/Z1": { eventId: "ev", name: "Zed", email: "zed@mail.com", status: "pending", quantity: 1, reservationExpiresAt: NOW + 300_000 },
    "tickets/R1": { eventId: "ev", name: "Rev", email: "rev@mail.com", status: "pending", paymentReview: true, quantity: 1, reservationExpiresAt: NOW - 60_000 },
    "tickets/O1": { eventId: "old", name: "Ola", email: "ola@mail.com", status: "pending", quantity: 1, reservationExpiresAt: 1 },
    "tickets/U1": { eventId: "ev", name: "Una", email: "una@mail.com", status: "pending", quantity: 1, reservationExpiresAt: NOW - 60_000 },
    "suppressed_emails/una@mail.com": { reason: "unsubscribed" },
  });
  fbAdmin.adminDb.mockImplementation(() => fake.db);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("who didn't finish paying", () => {
  it("one row per person, failed or abandoned, leaving out people with nothing to follow up", async () => {
    const { rows, paystackChecked } = await listUnpaidCheckouts(NOW);
    expect(paystackChecked).toBe(true);
    expect(rows.map((r) => r.email)).toEqual(["KEMI@mail.com", "Tolu@Mail.com"]);
    const [kemi, tolu] = rows;
    expect(kemi).toMatchObject({ name: "Kemi O", refs: ["A1", "A2"], ticketType: "After Dark Pass", quantity: 2, amount: 3_400_000, failed: false, reminderSentAt: NOW - 86_400_000 });
    expect(tolu).toMatchObject({ name: "Tolu", refs: ["F1"], failed: true, eventTitle: "Dine At Night - Edition 2", venue: "Federal Palace Hotel" });
  });

  it("when Paystack can't be asked, nobody is labelled", async () => {
    paystackDown = true;
    const { rows, paystackChecked } = await listUnpaidCheckouts(NOW);
    expect(paystackChecked).toBe(false);
    expect(rows.every((r) => r.failed === null)).toBe(true);
  });

  it("the list route is admin-only", async () => {
    session.getAdminEmail.mockResolvedValueOnce(null);
    expect((await listRoute(req("/api/admin/newsletter/checkouts"))).status).toBe(401);
    const res = await listRoute(req("/api/admin/newsletter/checkouts"));
    expect((await res.json()).rows).toHaveLength(2);
  });
});

describe("emailing them", () => {
  it("'Matched to each person': declined payments get the payment-failed email, the rest the reminder, each with their own order", async () => {
    const res = await createRoute(req("/api/admin/newsletter/campaigns", { audience: "checkouts", references: ["F1", "A2", "V1"], template: "auto" }));
    const data = await res.json();
    expect(data.ok).toBe(true);
    const byTo = Object.fromEntries(mailjet.map((m) => [m.To[0].Email, m]));
    expect(Object.keys(byTo).sort()).toEqual(["KEMI@mail.com", "Tolu@Mail.com"]); // Victoria paid
    expect(byTo["Tolu@Mail.com"].Subject).toBe("Tolu, your payment for Dine At Night - Edition 2 didn't go through");
    expect(byTo["Tolu@Mail.com"].HTMLPart).toContain("2× VIP");
    expect(byTo["KEMI@mail.com"].Subject).toBe("Kemi O, you left your spot at Dine At Night - Edition 2 👀");
    expect(byTo["KEMI@mail.com"].TextPart).toContain("Unsubscribe:");
    // Noted on their checkouts, so the list shows "Emailed …" and Tickets → Pending knows
    for (const ref of ["F1", "A1", "A2"]) expect(fake.store.get(`tickets/${ref}`)).toMatchObject({ reminderSentBy: "admin@dineatnight.com" });
    expect(fake.store.get("tickets/F1")?.reminderSentAt).toBeGreaterThan(NOW - 1000);
    // The Sent tab says what went out
    const campaign = [...fake.store.entries()].find(([k]) => k.startsWith("newsletters/"))?.[1] as Record<string, unknown>;
    expect(campaign).toMatchObject({ audience: "checkouts", template: "auto", subject: "Didn't finish paying: reminder or payment-failed email" });
  });

  it("a fixed template goes to everyone picked", async () => {
    await createRoute(req("/api/admin/newsletter/campaigns", { audience: "checkouts", references: ["F1", "A1"], template: "ticket_checkout_reminder" }));
    expect(mailjet.map((m) => m.Subject).sort()).toEqual([
      "Kemi O, you left your spot at Dine At Night - Edition 2 👀",
      "Tolu, you left your spot at Dine At Night - Edition 2 👀",
    ]);
  });

  it("'Write my own' goes to the people still unpaid, whatever emails the page sent", async () => {
    await createRoute(
      req("/api/admin/newsletter/campaigns", { audience: "checkouts", references: ["A2"], emails: ["someone@else.com"], subject: "Last call", bodyHtml: "<p>Tickets are nearly gone</p>" }),
    );
    expect(mailjet.map((m) => [m.To[0].Email, m.Subject])).toEqual([["KEMI@mail.com", "Last call"]]);
  });

  it("someone who pays while their email waits in the queue is skipped", async () => {
    vi.stubEnv("MAILJET_DAILY_LIMIT", "0");
    vi.stubEnv("RESEND_NEWSLETTER_DAILY_LIMIT", "0");
    const data = await (await createRoute(req("/api/admin/newsletter/campaigns", { audience: "checkouts", references: ["F1", "A2"], template: "auto" }))).json();
    expect(mailjet).toHaveLength(0); // nothing left today
    fake.store.set("tickets/F1", { ...fake.store.get("tickets/F1"), status: "paid" });
    vi.stubEnv("MAILJET_DAILY_LIMIT", "190");
    await sender.runCampaign(data.id, { deadline: Date.now() + 240_000, sleep: async () => {} });
    expect(mailjet.map((m) => m.To[0].Email)).toEqual(["KEMI@mail.com"]);
  });

  it("refuses when everyone picked has paid since", async () => {
    const res = await createRoute(req("/api/admin/newsletter/campaigns", { audience: "checkouts", references: ["V1"], template: "auto" }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Everyone you picked has paid since, or tickets aren't on sale any more.");
  });

  it("typed-in addresses: only real-looking ones are sent to", async () => {
    await createRoute(
      req("/api/admin/newsletter/campaigns", { audience: "typed", emails: ["ada@example.com", "not-an-email", "bad@x", " tolu@example.com "], subject: "Hi", bodyHtml: "<p>Hello</p>" }),
    );
    expect(mailjet.map((m) => m.To[0].Email).sort()).toEqual(["ada@example.com", "tolu@example.com"]);
  });

  it("preview shows the email the first person would get, and can send a [TEST] copy", async () => {
    const res = await previewRoute(req("/api/admin/newsletter/checkouts/preview", { reference: "F1", template: "auto" }));
    const data = await res.json();
    expect(data).toMatchObject({ ok: true, to: "Tolu@Mail.com", key: "ticket_payment_failed", subject: "Tolu, your payment for Dine At Night - Edition 2 didn't go through" });
    expect(mailjet).toHaveLength(0);
    await previewRoute(req("/api/admin/newsletter/checkouts/preview", { reference: "F1", template: "auto", testTo: "me@dineatnight.com" }));
    expect(mailjet.map((m) => [m.To[0].Email, m.Subject])).toEqual([["me@dineatnight.com", "[TEST] Tolu, your payment for Dine At Night - Edition 2 didn't go through"]]);
  });
});
