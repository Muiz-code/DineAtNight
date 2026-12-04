import { beforeEach, describe, expect, it, vi } from "vitest";
import crypto from "crypto";
import { NextRequest } from "next/server";
import { createFakeFirestore } from "./fakeFirestore";

// ── Mocks: nothing here reaches Firestore, Paystack or an inbox ─────────────
let fake: ReturnType<typeof createFakeFirestore>;
vi.mock("@/lib/firebase-admin", () => ({ adminDb: () => fake.db }));
vi.mock("@/lib/checkin", () => ({ pushTicketToCheckin: vi.fn(async () => {}) }));
const sent = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock("@/lib/resend", () => ({
  formatOrdinalDate: () => "17th December",
  sendTicketConfirmationEmail: vi.fn(async (data: Record<string, unknown>) => {
    sent.push(data);
    return true;
  }),
  sendStaffPassLinkEmail: vi.fn(async (data: Record<string, unknown>) => {
    sent.push(data);
    return true;
  }),
  sendStaffPassLinkEmails: vi.fn(async (list: Record<string, unknown>[]) => {
    sent.push(...list);
    return list.map(() => true);
  }),
  renderStaffPassLinkEmail: vi.fn((data: Record<string, unknown>) => ({
    subject: `Staff passes for ${data.brandName}`,
    html: `<a href="${data.link}">Get</a>`,
    text: "",
  })),
}));
const quota = vi.hoisted(() => ({ left: 100 }));
vi.mock("@/lib/emailQuota", () => ({ resendLeftToday: vi.fn(async () => quota.left) }));
vi.mock("@/lib/emailTemplates", () => ({ getSiteEmailFields: vi.fn(async () => ({})) }));
const afterFns = vi.hoisted(() => [] as (() => unknown)[]);
vi.mock("next/server", async (orig) => ({
  ...(await orig<typeof import("next/server")>()),
  after: (fn: () => unknown) => void afterFns.push(fn),
}));
const adminSession = vi.hoisted(() => ({ email: null as string | null }));
vi.mock("@/lib/session", async (orig) => ({
  ...(await orig<typeof import("@/lib/session")>()),
  getAdminEmail: vi.fn(async () => adminSession.email),
}));

const sp = await import("@/lib/staffPasses");
const { passesLeft, parseStaffList } = await import("@/lib/staffPassRules");
const { createPendingTicket, markTicketPaid, quoteTicket, getEventTicketAvailability } = await import("@/lib/payments");
const { confirmTicketScan } = await import("@/lib/scanners");
const { deliverStaffPassOrder, resendTicketEmail } = await import("@/lib/ticketDelivery");
const linkRoute = await import("@/app/api/staff-pass/[token]/route");
const verifyRoute = await import("@/app/api/staff-pass/verify/route");
const { POST: webhook } = await import("@/app/api/paystack/webhook/route");
const adminRoute = await import("@/app/api/admin/staff-passes/route");
const adminIdRoute = await import("@/app/api/admin/staff-passes/[id]/route");
const adminEmailRoute = await import("@/app/api/admin/staff-passes/[id]/email/route");
const bulkRoute = await import("@/app/api/admin/staff-passes/bulk/route");

const ADMIN = "tami@dineatnight.com";
const EVENT_DATE = { seconds: Date.UTC(2026, 11, 17, 19) / 1000 };

beforeEach(() => {
  sent.length = 0;
  afterFns.length = 0;
  quota.left = 100;
  adminSession.email = null;
  vi.unstubAllGlobals();
  fake = createFakeFirestore({
    "events/ev": {
      title: "DAN 5",
      status: "active",
      isPast: false,
      ticketPrice: 15000,
      ticketTypes: [{ name: "GA", price: 15000 }],
      totalTickets: 2,
      soldTickets: 0,
      date: EVENT_DATE,
      venue: "Lagos",
    },
    "events/old": { title: "DAN 4", status: "ended", isPast: true, ticketPrice: 1, totalTickets: 0, soldTickets: 0 },
    "vendors/v1": { brandName: "Suya Spot", ownerName: "Ada", email: "ada@suya.com", status: "approved", logoUrl: "https://x/logo.png" },
    "vendors/v2": { brandName: "Pending Co", ownerName: "Bo", email: "bo@x.com", status: "pending" },
  });
});

const createOffer = (over: Record<string, unknown> = {}) =>
  sp.createStaffPassOffer({ vendorId: "v1", eventId: "ev", limit: 3, payer: "vendor", ...over }, ADMIN);
const staff = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `Staff ${i + 1}`, email: `s${i + 1}@x.com` }));
const offerDoc = (id: string) => fake.store.get(`vendor_staff_passes/${id}`)!;

/** Quote + hold, as the link route does (without Paystack). */
async function hold(token: string, reference: string, people = staff(1), payer = { payerName: "Ada", payerEmail: "ada@suya.com" }) {
  const q = await sp.quoteStaffPassOrder(token, people.length);
  return sp.createPendingStaffPassOrder({ token, offerId: q.offerId, reference, staff: people, amountKobo: q.amountKobo, ...payer });
}

describe("admin: creating and editing staff passes", () => {
  it("creates an offer at ₦10,000 by default with an unguessable private link", async () => {
    const o = await createOffer();
    expect(o).toMatchObject({ id: "v1__ev", brandName: "Suya Spot", eventTitle: "DAN 5", priceNaira: 10_000, limit: 3, payer: "vendor", active: true, issued: 0, left: 3 });
    expect(o.token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    const view = await sp.getStaffPassPublicView(o.token);
    expect(view).toMatchObject({ state: "open", brandName: "Suya Spot", priceNaira: 10_000, left: 3, payer: "vendor", venue: "Lagos" });
    // The public page never gets the vendor's contact details or the token
    expect(JSON.stringify(view)).not.toMatch(/ada@suya\.com|Ada"|v1__ev/);
    expect(JSON.stringify(view)).not.toContain(o.token);
  });

  it("refuses unapproved vendors, ended events, a second offer for the same event, and bad settings", async () => {
    await expect(createOffer({ vendorId: "v2" })).rejects.toThrow(/approved vendors/);
    await expect(createOffer({ eventId: "old" })).rejects.toThrow(/ended/);
    await expect(createOffer({ limit: 0 })).rejects.toThrow(/how many passes/);
    await expect(createOffer({ payer: "sponsor" })).rejects.toThrow(/who pays/);
    await expect(createOffer({ priceNaira: 5.5 })).rejects.toThrow(/price/);
    await createOffer();
    await expect(createOffer()).rejects.toThrow(/already has staff passes/);
  });

  it("edits price, limit and who pays; the limit can't go below passes bought or being paid for", async () => {
    const o = await createOffer({ limit: 5 });
    const u = await sp.updateStaffPassOffer(o.id, { priceNaira: 12_000, limit: 4, payer: "staff" }, ADMIN);
    expect(u).toMatchObject({ priceNaira: 12_000, limit: 4, payer: "staff", updatedBy: ADMIN });
    await sp.updateStaffPassOffer(o.id, { payer: "vendor" }, ADMIN);
    await hold(o.token, "R1", staff(2));
    await expect(sp.updateStaffPassOffer(o.id, { limit: 1 }, ADMIN)).rejects.toThrow(/2 are being paid for right now, so the limit can't go below 2/);
    expect((await sp.updateStaffPassOffer(o.id, { limit: 2 }, ADMIN)).left).toBe(0);
  });

  it("a price change only affects checkouts started after it", async () => {
    const o = await createOffer();
    await hold(o.token, "R1", staff(1)); // at ₦10,000
    await sp.updateStaffPassOffer(o.id, { priceNaira: 15_000 }, ADMIN);
    expect((await sp.quoteStaffPassOrder(o.token, 1)).amountKobo).toBe(1_500_000);
    expect(await sp.markStaffPassOrderPaid("R1", 1_000_000)).toBe(true);
    expect(fake.store.get("tickets/R1")).toMatchObject({ amount: 1_000_000 });
  });

  it("pausing closes the link; resuming opens it again", async () => {
    const o = await createOffer();
    await sp.updateStaffPassOffer(o.id, { active: false }, ADMIN);
    expect((await sp.getStaffPassPublicView(o.token))?.state).toBe("paused");
    await expect(sp.quoteStaffPassOrder(o.token, 1)).rejects.toThrow(/isn't available right now/);
    await sp.updateStaffPassOffer(o.id, { active: true }, ADMIN);
    expect((await sp.getStaffPassPublicView(o.token))?.state).toBe("open");
  });

  it("a vendor whose approval is revoked can't use the link", async () => {
    const o = await createOffer();
    fake.store.get("vendors/v1")!.status = "declined";
    expect((await sp.getStaffPassPublicView(o.token))?.state).toBe("paused");
    await expect(hold(o.token, "R1")).rejects.toThrow(/isn't available right now/);
  });

  it("a new link stops the old one working", async () => {
    const o = await createOffer();
    const u = await sp.newStaffPassLink(o.id, ADMIN);
    expect(u.token).not.toBe(o.token);
    expect(await sp.getStaffPassPublicView(o.token)).toBeNull();
    await expect(sp.quoteStaffPassOrder(o.token, 1)).rejects.toThrow(/isn't valid any more/);
    // A checkout quoted on the old link can't hold passes after the switch either
    await expect(
      sp.createPendingStaffPassOrder({ token: o.token, offerId: o.id, reference: "R1", staff: staff(1), amountKobo: 1_000_000, payerName: "Ada", payerEmail: "a@x.com" }),
    ).rejects.toThrow(/isn't valid any more/);
    expect((await sp.getStaffPassPublicView(u.token))?.state).toBe("open");
  });
});

describe("buying on the link", () => {
  it("prices on the server: a checkout at any other amount is refused and holds nothing", async () => {
    const o = await createOffer();
    await expect(
      sp.createPendingStaffPassOrder({ token: o.token, offerId: o.id, reference: "R1", staff: staff(2), amountKobo: 100, payerName: "Ada", payerEmail: "a@x.com" }),
    ).rejects.toThrow(/price has changed/);
    expect(fake.store.has("vendor_staff_orders/R1")).toBe(false);
    expect(offerDoc(o.id).holds).toEqual({});
  });

  it("enforces the vendor's limit, counting open checkouts", async () => {
    const o = await createOffer({ limit: 3 });
    await hold(o.token, "R1", staff(2));
    await expect(sp.quoteStaffPassOrder(o.token, 2)).rejects.toThrow(/Only 1 pass left/);
    await hold(o.token, "R2", staff(1));
    expect((await sp.getStaffPassPublicView(o.token))?.state).toBe("sold_out");
    await expect(hold(o.token, "R3")).rejects.toThrow(/have been bought/);
  });

  it("two people paying at once can't go over the limit", async () => {
    const o = await createOffer({ limit: 3 });
    const q = await sp.quoteStaffPassOrder(o.token, 2);
    const go = (reference: string) =>
      sp.createPendingStaffPassOrder({ token: o.token, offerId: o.id, reference, staff: staff(2), amountKobo: q.amountKobo, payerName: "Ada", payerEmail: "a@x.com" });
    const results = await Promise.allSettled([go("A"), go("B")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect(passesLeft(offerDoc(o.id) as never, Date.now())).toBe(1);
  });

  it("a checkout's hold runs out after 15 minutes, freeing the passes", async () => {
    const o = await createOffer({ limit: 2 });
    await hold(o.token, "R1", staff(2));
    expect((await sp.getStaffPassPublicView(o.token))?.left).toBe(0);
    (offerDoc(o.id).holds as Record<string, { expiresAt: number }>).R1.expiresAt = Date.now() - 1;
    expect((await sp.getStaffPassPublicView(o.token))?.left).toBe(2);
  });

  it("vendor pays: one payment, one 1× ticket per staff member with their own name", async () => {
    const o = await createOffer({ limit: 5 });
    const order = await hold(o.token, "PAY1", staff(3));
    expect(order.amountKobo).toBe(3_000_000);
    expect(await sp.markStaffPassOrderPaid("PAY1", 3_000_000)).toBe(true);

    const refs = ["PAY1", "PAY1-2", "PAY1-3"];
    refs.forEach((ref, i) =>
      expect(fake.store.get(`tickets/${ref}`)).toMatchObject({
        kind: "vendor_staff",
        reference: ref,
        name: `Staff ${i + 1}`,
        email: `s${i + 1}@x.com`,
        quantity: 1,
        amount: 1_000_000,
        status: "paid",
        eventId: "ev",
        ticketType: "Vendor Staff Pass",
        vendorId: "v1",
        brandName: "Suya Spot",
        staffPassId: o.id,
        staffOrderReference: "PAY1",
        paidByVendor: true,
        purchasedBy: "Ada",
      }),
    );
    expect(offerDoc(o.id)).toMatchObject({ issued: 3, holds: {} });
    expect(fake.store.get("vendor_staff_orders/PAY1")).toMatchObject({ status: "paid", ticketReferences: refs });
    // Webhook + redirect both firing issue them once
    expect(await sp.markStaffPassOrderPaid("PAY1", 3_000_000)).toBe(false);
    expect([...fake.store.keys()].filter((k) => k.startsWith("tickets/"))).toHaveLength(3);
  });

  it("refuses an underpayment", async () => {
    const o = await createOffer();
    await hold(o.token, "PAY1", staff(2));
    await expect(sp.markStaffPassOrderPaid("PAY1", 1_000_000)).rejects.toThrow(/Amount mismatch/);
    expect(fake.store.has("tickets/PAY1")).toBe(false);
  });

  it("each staff member pays: one pass for one person", async () => {
    const o = await createOffer({ payer: "staff" });
    expect((await sp.getStaffPassPublicView(o.token))?.maxPerOrder).toBe(1);
    await expect(hold(o.token, "R2", staff(2))).rejects.toThrow(/one at a time/);
    await hold(o.token, "PAY2", [{ name: "Chidi Obi", email: "chidi@x.com" }], { payerName: "Chidi Obi", payerEmail: "chidi@x.com" });
    expect(await sp.markStaffPassOrderPaid("PAY2", 1_000_000)).toBe(true);
    expect(fake.store.get("tickets/PAY2")).toMatchObject({ name: "Chidi Obi", quantity: 1, paidByVendor: false, kind: "vendor_staff" });
    expect(fake.store.has("tickets/PAY2-2")).toBe(false);
  });

  it("a payment arriving after its hold ran out, once the passes are gone, issues nothing and goes to review", async () => {
    const o = await createOffer({ limit: 2 });
    await hold(o.token, "LATE", staff(2));
    (offerDoc(o.id).holds as Record<string, { expiresAt: number }>).LATE.expiresAt = Date.now() - 1;
    await hold(o.token, "NEW", staff(1));
    expect(await sp.markStaffPassOrderPaid("LATE", 2_000_000)).toBe(false);
    expect(fake.store.get("vendor_staff_orders/LATE")).toMatchObject({ status: "review" });
    expect(fake.store.has("tickets/LATE")).toBe(false);
    expect(offerDoc(o.id).issued).toBe(0);
    expect(await sp.markStaffPassOrderPaid("LATE", 2_000_000)).toBe(false);
    // …but with room left, a late payment is still honoured
    expect(await sp.markStaffPassOrderPaid("NEW", 1_000_000)).toBe(true);
  });

  it("cleans the staff list", () => {
    expect(parseStaffList([{ name: "  Ada   Obi ", email: " ADA@x.com " }], 5)).toEqual([{ name: "Ada Obi", email: "ada@x.com" }]);
    expect(parseStaffList([], 5)).toMatch(/at least one/);
    expect(parseStaffList(staff(3), 2)).toMatch(/up to 2/);
    expect(parseStaffList([{ name: "A", email: "a@x.com" }], 5)).toMatch(/full name/);
    expect(parseStaffList([{ name: "Ada", email: "nope" }, { name: "Bo", email: "bo@x.com" }], 5)).toMatch(/valid email for staff member 1/);
  });
});

describe("staff passes don't touch the event's public tickets", () => {
  it("leaves soldTickets, capacity and tier limits alone", async () => {
    const o = await createOffer({ limit: 5 });
    await hold(o.token, "PAY1", staff(3));
    await sp.markStaffPassOrderPaid("PAY1", 3_000_000);
    // The event (capacity 2) still has both public tickets after 3 staff passes
    expect(fake.updates.some((u) => u.path === "events/ev")).toBe(false);
    expect((await getEventTicketAvailability("ev")).available).toBe(2);
    await expect(quoteTicket("ev", 2, "GA")).resolves.toMatchObject({ unitPrice: 15000 });

    // Selling the public tickets counts only them
    await createPendingTicket({ reference: "PUB", eventId: "ev", eventTitle: "DAN 5", name: "Buyer", email: "b@x.com", phone: "", quantity: 2, ticketType: "GA", amount: 3_000_000 });
    expect(await markTicketPaid("PUB", 3_000_000)).toBe(true);
    expect(fake.store.get("events/ev")?.soldTickets).toBe(2);
    expect((await getEventTicketAvailability("ev")).sold).toBe(2);
  });
});

describe("at the gate", () => {
  const staffActor = { id: "s1", name: "Tunde", kind: "staff" as const };
  beforeEach(() => {
    // A ticket type that happens to share the staff-pass name, with an entry time long gone
    fake.store.set("events/gate", {
      title: "DAN 5",
      date: EVENT_DATE,
      ticketTypes: [{ name: "Vendor Staff Pass", price: 1, entryStart: "20:00", entryEnd: "21:00" }],
      allowEntryOverride: false,
    });
    fake.store.set("tickets/STAFF1", {
      kind: "vendor_staff", eventId: "gate", eventTitle: "DAN 5", name: "Chidi Obi", email: "chidi@x.com", quantity: 1,
      status: "paid", ticketType: "Vendor Staff Pass", brandName: "Suya Spot", vendorId: "v1",
    });
    fake.store.set("tickets/PUB1", { eventId: "gate", eventTitle: "DAN 5", name: "Ada", quantity: 1, status: "paid", ticketType: "Vendor Staff Pass" });
  });

  it("admits a staff pass at any time and shows the brand and the staff member's name", async () => {
    const late = Date.UTC(2026, 11, 18, 3); // 4 AM, well after any entry time
    const res = await confirmTicketScan("STAFF1", staffActor, undefined, { now: late });
    expect(res).toMatchObject({ result: "confirmed", ticket: { name: "Chidi Obi", staffPass: { brandName: "Suya Spot" } } });
    expect(JSON.stringify(res)).not.toContain("chidi@x.com");
    // The same ticket type on an ordinary ticket is still held to its entry time
    expect(await confirmTicketScan("PUB1", staffActor, undefined, { now: late })).toMatchObject({ result: "too_late" });
    expect((await confirmTicketScan("STAFF1", staffActor)).result).toBe("already");
  });
});

describe("emails", () => {
  it("each staff member gets their own pass email, with the brand and who paid", async () => {
    const o = await createOffer({ limit: 5 });
    await hold(o.token, "PAY1", staff(2));
    await sp.markStaffPassOrderPaid("PAY1", 2_000_000);
    await deliverStaffPassOrder("PAY1");
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({ name: "Staff 1", email: "s1@x.com", reference: "PAY1", quantity: 1, staffPass: { brandName: "Suya Spot", paidByVendor: true }, venue: "Lagos" });
    expect(sent[1]).toMatchObject({ name: "Staff 2", email: "s2@x.com", reference: "PAY1-2" });
    expect(sent[0].entryTime).toBeUndefined();
    expect(sent[0].sentBy).toBeUndefined();

    sent.length = 0;
    expect(await resendTicketEmail("PAY1-2")).toEqual({ ok: true, sentTo: "s2@x.com" });
    expect(sent[0]).toMatchObject({ reference: "PAY1-2", staffPass: { brandName: "Suya Spot" } });
  });

  it("an unpaid order sends nothing", async () => {
    const o = await createOffer();
    await hold(o.token, "PAY1", staff(1));
    await deliverStaffPassOrder("PAY1");
    expect(sent).toHaveLength(0);
  });
});

describe("routes", () => {
  const paystackInit = () => {
    const fetchMock = vi.fn(async () => ({ json: async () => ({ status: true, data: { reference: "PSREF1", authorization_url: "https://checkout.paystack.com/abc" } }) }));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  };
  const post = (token: string, body: object) =>
    linkRoute.POST(new NextRequest(`http://localhost/api/staff-pass/${token}`, { method: "POST", body: JSON.stringify(body) }), {
      params: Promise.resolve({ token }),
    });
  const get = (token: string) => linkRoute.GET(new NextRequest(`http://localhost/api/staff-pass/${token}`), { params: Promise.resolve({ token }) });

  it("the link page: unknown and replaced links are 404", async () => {
    expect((await get("x".repeat(32))).status).toBe(404);
    expect((await get("../etc")).status).toBe(404);
    const o = await createOffer();
    expect((await get(o.token)).status).toBe(200);
    await sp.newStaffPassLink(o.id, ADMIN);
    expect((await get(o.token)).status).toBe(404);
  });

  it("checkout charges the offer's price on Paystack, whatever the browser sends, and holds the passes", async () => {
    const o = await createOffer();
    const fetchMock = paystackInit();
    const res = await post(o.token, { staff: staff(2), payerName: "Ada", payerEmail: "ada@suya.com", termsAccepted: true, priceNaira: 1, amount: 100 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ authorization_url: "https://checkout.paystack.com/abc", reference: "PSREF1" });
    const calls = fetchMock.mock.calls as unknown as [string, { body: string }][];
    const sentToPaystack = JSON.parse(calls[0][1].body);
    expect(sentToPaystack).toMatchObject({ amount: 2_000_000, email: "ada@suya.com", metadata: { kind: "vendor_staff_pass", offerId: o.id, quantity: 2 } });
    expect(sentToPaystack.callback_url).toMatch(new RegExp(`/staff-pass/${o.token}$`));
    expect(fake.store.get("vendor_staff_orders/PSREF1")).toMatchObject({ status: "pending", amountKobo: 2_000_000, payer: "vendor" });
  });

  it("checkout on a paused link, or past the limit, never reaches Paystack", async () => {
    const o = await createOffer({ limit: 1 });
    const fetchMock = paystackInit();
    expect((await post(o.token, { staff: staff(2), payerName: "Ada", payerEmail: "a@x.com", termsAccepted: true })).status).toBe(409);
    await sp.updateStaffPassOffer(o.id, { active: false }, ADMIN);
    const res = await post(o.token, { staff: staff(1), payerName: "Ada", payerEmail: "a@x.com", termsAccepted: true });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/isn't available right now/);
    expect((await post(o.token, { staff: staff(1), payerName: "Ada", payerEmail: "a@x.com" })).status).toBe(400); // terms
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("each staff member pays: the staff member is the payer", async () => {
    const o = await createOffer({ payer: "staff" });
    const fetchMock = paystackInit();
    expect((await post(o.token, { staff: [{ name: "Chidi Obi", email: "chidi@x.com" }], termsAccepted: true })).status).toBe(200);
    const calls = fetchMock.mock.calls as unknown as [string, { body: string }][];
    expect(JSON.parse(calls[0][1].body)).toMatchObject({ email: "chidi@x.com", amount: 1_000_000 });
    expect(fake.store.get("vendor_staff_orders/PSREF1")).toMatchObject({ payerName: "Chidi Obi", payer: "staff" });
  });

  it("the Paystack webhook issues staff passes (not public tickets) once", async () => {
    const o = await createOffer();
    await hold(o.token, "PAY1", staff(2));
    const body = JSON.stringify({ event: "charge.success", data: { reference: "PAY1", amount: 2_000_000, metadata: { kind: "vendor_staff_pass", offerId: o.id } } });
    const sig = crypto.createHmac("sha512", "sk_test_unit").update(body).digest("hex");
    const call = () => webhook(new NextRequest("http://localhost/api/paystack/webhook", { method: "POST", body, headers: { "x-paystack-signature": sig } }));
    expect((await call()).status).toBe(200);
    expect(fake.store.get("tickets/PAY1-2")).toMatchObject({ kind: "vendor_staff" });
    expect(afterFns).toHaveLength(1);
    expect((await call()).status).toBe(200);
    expect(afterFns).toHaveLength(1);
  });

  it("the return page confirms with Paystack and lists the passes", async () => {
    const o = await createOffer();
    await hold(o.token, "PAY1", staff(2));
    vi.stubGlobal("fetch", vi.fn(async () => ({ json: async () => ({ status: true, data: { status: "success", amount: 2_000_000 } }) })));
    const res = await verifyRoute.GET(new NextRequest("http://localhost/api/staff-pass/verify?reference=PAY1"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: true,
      brandName: "Suya Spot",
      passes: [
        { name: "Staff 1", reference: "PAY1" },
        { name: "Staff 2", reference: "PAY1-2" },
      ],
    });
    expect(afterFns).toHaveLength(1);
  });

  it("admin routes are admin-only and create, edit, replace and email", async () => {
    const req = (url: string, init?: { method: string; body?: string }) => new NextRequest(`http://localhost${url}`, init);
    expect((await adminRoute.GET(req("/api/admin/staff-passes?vendorId=v1"))).status).toBe(401);
    expect((await adminRoute.POST(req("/api/admin/staff-passes", { method: "POST", body: "{}" }))).status).toBe(401);
    adminSession.email = ADMIN;

    const created = await adminRoute.POST(
      req("/api/admin/staff-passes", { method: "POST", body: JSON.stringify({ vendorId: "v1", eventId: "ev", priceNaira: 8000, limit: 4, payer: "vendor" }) }),
    );
    expect(created.status).toBe(200);
    const { offer } = await created.json();
    expect(offer.url).toBe(`http://localhost/staff-pass/${offer.token}`);
    expect(offer.priceNaira).toBe(8000);

    const ctx = { params: Promise.resolve({ id: offer.id }) };
    const relinked = await (await adminIdRoute.PATCH(req(`/api/admin/staff-passes/${offer.id}`, { method: "PATCH", body: JSON.stringify({ newLink: true }) }), ctx)).json();
    expect(relinked.offer.token).not.toBe(offer.token);
    const bad = await adminIdRoute.PATCH(req(`/api/admin/staff-passes/${offer.id}`, { method: "PATCH", body: JSON.stringify({ limit: -1 }) }), ctx);
    expect(bad.status).toBe(400);

    const emailed = await adminEmailRoute.POST(req(`/api/admin/staff-passes/${offer.id}/email`, { method: "POST" }), ctx);
    expect(await emailed.json()).toEqual({ ok: true, sentTo: "ada@suya.com" });
    expect(sent.at(-1)).toMatchObject({ email: "ada@suya.com", brandName: "Suya Spot", priceNaira: 8000, passes: 4, link: `http://localhost/staff-pass/${relinked.offer.token}` });
    expect(offerDoc(offer.id).lastEmailedTo).toBe("ada@suya.com");

    const details = await (await adminIdRoute.GET(req(`/api/admin/staff-passes/${offer.id}`), ctx)).json();
    expect(details).toMatchObject({ offer: { id: offer.id }, passes: [], review: [] });
    const list = await (await adminRoute.GET(req("/api/admin/staff-passes?vendorId=v1"))).json();
    expect(list.offers).toHaveLength(1);
  });
});

describe("admin: bulk staff passes", () => {
  const post = (body: Record<string, unknown>) =>
    bulkRoute.POST(new NextRequest("http://localhost/api/admin/staff-passes/bulk", { method: "POST", body: JSON.stringify(body) }));
  const addVendors = () => {
    fake.store.set("vendors/v3", { brandName: "Chops", ownerName: "Chi", email: "chi@chops.com", status: "approved" });
    fake.store.set("vendors/v4", { brandName: "No Mail", ownerName: "Nn", email: "", status: "approved" });
  };

  it("is admin-only", async () => {
    expect((await post({ eventId: "ev", vendorIds: ["v1"], limit: 2, payer: "vendor" })).status).toBe(401);
    expect((await bulkRoute.GET(new NextRequest("http://localhost/api/admin/staff-passes/bulk"))).status).toBe(401);
  });

  it("gives each vendor their own link, keeps existing passes, skips unapproved vendors and emails each link", async () => {
    adminSession.email = ADMIN;
    addVendors();
    const before = await createOffer({ limit: 7 }); // v1 already has passes (never emailed)
    const res = await post({ eventId: "ev", vendorIds: ["v1", "v2", "v3", "v4"], priceNaira: 8000, limit: 2, payer: "staff", sendEmail: true });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ eventTitle: "DAN 5", created: 2, existing: 1, skipped: 1, emailed: 2 });
    const row = (id: string) => body.rows.find((r: { vendorId: string }) => r.vendorId === id);
    expect(row("v2")).toMatchObject({ outcome: "skipped", note: "Not approved" });
    expect(row("v4")).toMatchObject({ outcome: "created", emailed: false, note: "No valid email on their application" });
    expect(row("v1")).toMatchObject({ outcome: "existing", emailed: true });

    // v1 keeps its own settings and link; the new ones get the bulk settings
    expect(offerDoc("v1__ev")).toMatchObject({ limit: 7, token: before.token, lastEmailedTo: "ada@suya.com" });
    expect(offerDoc("v3__ev")).toMatchObject({ limit: 2, priceNaira: 8000, payer: "staff", issued: 0, lastEmailedTo: "chi@chops.com" });
    expect(offerDoc("v4__ev").lastEmailedAt).toBeNull();
    expect(fake.store.has("vendor_staff_passes/v2__ev")).toBe(false);
    const tokens = ["v1", "v3", "v4"].map((v) => offerDoc(`${v}__ev`).token);
    expect(new Set(tokens).size).toBe(3);

    // Each email carries that vendor's own link
    expect(sent).toHaveLength(2);
    expect(sent.find((e) => e.email === "chi@chops.com")).toMatchObject({ brandName: "Chops", passes: 2, priceNaira: 8000, payer: "staff", link: `http://localhost/staff-pass/${offerDoc("v3__ev").token}` });

    // Running it again makes nothing new and emails nobody twice
    sent.length = 0;
    const again = await (await post({ eventId: "ev", vendorIds: ["v1", "v3", "v4"], limit: 2, payer: "staff", sendEmail: true })).json();
    expect(again).toMatchObject({ created: 0, existing: 3, emailed: 0 });
    expect(sent).toHaveLength(0);
  });

  it("stops at today's email allowance (keeping some for tickets) and a later run sends the rest", async () => {
    adminSession.email = ADMIN;
    addVendors();
    quota.left = 21; // 20 are kept for ticket emails, so 1 can go
    const body = await (await post({ eventId: "ev", vendorIds: ["v1", "v3"], limit: 2, payer: "vendor", sendEmail: true })).json();
    expect(body).toMatchObject({ created: 2, emailed: 1, emailsLeft: 0 });
    expect(body.rows.filter((r: { note?: string }) => r.note === "Not emailed: today's email limit reached")).toHaveLength(1);

    quota.left = 100;
    sent.length = 0;
    const later = await (await post({ eventId: "ev", vendorIds: ["v1", "v3"], limit: 2, payer: "vendor", sendEmail: true })).json();
    expect(later).toMatchObject({ created: 0, existing: 2, emailed: 1 });
    expect(sent).toHaveLength(1);
  });

  it("without sendEmail only makes links; refuses ended events and bad settings", async () => {
    adminSession.email = ADMIN;
    const ok = await (await post({ eventId: "ev", vendorIds: ["v1"], limit: 2, payer: "vendor" })).json();
    expect(ok).toMatchObject({ created: 1, emailed: 0, emailsLeft: null });
    expect(sent).toHaveLength(0);
    expect((await post({ eventId: "old", vendorIds: ["v1"], limit: 2, payer: "vendor" })).status).toBe(400);
    expect((await post({ eventId: "ev", vendorIds: [], limit: 2, payer: "vendor" })).status).toBe(400);
    expect((await post({ eventId: "ev", vendorIds: ["v1"], limit: 0, payer: "vendor" })).status).toBe(400);
  });

  it("previews one vendor's email without creating anything", async () => {
    adminSession.email = ADMIN;
    const res = await post({ preview: true, vendorId: "v1", eventId: "ev", limit: 2, payer: "vendor" });
    expect(await res.json()).toMatchObject({ to: "ada@suya.com", subject: "Staff passes for Suya Spot" });
    expect(fake.store.has("vendor_staff_passes/v1__ev")).toBe(false);
  });
});
