import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeFirestore } from "./fakeFirestore";

let fake: ReturnType<typeof createFakeFirestore>;
vi.mock("@/lib/firebase-admin", () => ({ adminDb: () => fake.db }));
const { recordPaymentDispute, disputeReference, disputeStatusFor, isDisputeEvent, blocksEntry } = await import("@/lib/disputes");
const { confirmTicketScan } = await import("@/lib/scanners");

const logs = () => [...fake.store.entries()].filter(([p]) => p.startsWith("admin_logs/")).map(([, d]) => d);
const NOW = 1_765_000_000_000;

beforeEach(() => {
  fake = createFakeFirestore({
    // The event started an hour ago, so the tickets are on their day
    "events/ev": { title: "DAN", date: { seconds: Math.floor(Date.now() / 1000) - 3600 } },
    // Ada bought 2, the second sent to Bo
    "tickets/ORD": { reference: "ORD", eventId: "ev", eventTitle: "DAN", name: "Ada", status: "paid", amount: 3_400_000, quantity: 1, orderQuantity: 2, ticketType: "After Dark Pass", guestReferences: ["ORD-2"] },
    "tickets/ORD-2": { reference: "ORD-2", eventId: "ev", eventTitle: "DAN", name: "Bo", status: "paid", amount: 0, quantity: 1, ticketType: "After Dark Pass", parentReference: "ORD" },
    // A vendor paid for 2 staff passes
    "vendor_staff_orders/SP": { reference: "SP", status: "paid", amountKobo: 2_000_000, staff: [{}, {}], brandName: "Suya Spot", eventTitle: "DAN", payerName: "Chidi", ticketReferences: ["SP", "SP-2"] },
    "tickets/SP": { reference: "SP", kind: "vendor_staff", eventId: "ev", eventTitle: "DAN", name: "Dayo", status: "paid", quantity: 1 },
    "tickets/SP-2": { reference: "SP-2", kind: "vendor_staff", eventId: "ev", eventTitle: "DAN", name: "Eze", status: "confirmed", quantity: 1 },
    "merch_orders/M1": { reference: "M1", status: "paid", name: "Eve" },
  });
});

describe("reading Paystack's dispute webhooks", () => {
  it("recognises dispute events and finds the payment reference", () => {
    expect(isDisputeEvent("charge.dispute.create")).toBe(true);
    expect(isDisputeEvent("charge.success")).toBe(false);
    expect(disputeReference({ transaction: { reference: "ORD" } })).toBe("ORD");
    expect(disputeReference({ transaction_reference: "ORD" })).toBe("ORD");
  });

  it("only a resolve we won (declined) clears it; anything unclear stays refused", () => {
    expect(disputeStatusFor("charge.dispute.create", {})).toBe("open");
    expect(disputeStatusFor("charge.dispute.remind", {})).toBe("open");
    expect(disputeStatusFor("charge.dispute.resolve", { resolution: "declined" })).toBe("won");
    expect(disputeStatusFor("charge.dispute.resolve", { resolution: "merchant-accepted" })).toBe("lost");
    expect(disputeStatusFor("charge.dispute.resolve", {})).toBe("lost");
    expect(blocksEntry({ status: "open", at: 0 })).toBe(true);
    expect(blocksEntry({ status: "lost", at: 0 })).toBe(true);
    expect(blocksEntry({ status: "won", at: 0 })).toBe(false);
    expect(blocksEntry(undefined)).toBe(false);
  });
});

describe("recordPaymentDispute", () => {
  it("flags the buyer's ticket and every guest ticket, and tells admins", async () => {
    const r = await recordPaymentDispute("ORD", "charge.dispute.create", { status: "awaiting-merchant-feedback" }, NOW);
    expect(r).toEqual({ outcome: "flagged", status: "open", tickets: 2, admitted: 0 });
    expect(fake.store.get("tickets/ORD")!.dispute).toEqual({ status: "open", at: NOW, paystackStatus: "awaiting-merchant-feedback" });
    expect(fake.store.get("tickets/ORD-2")!.dispute).toMatchObject({ status: "open" });
    expect(logs()).toEqual([expect.objectContaining({ action: "PAYMENT_DISPUTE", entityId: "ORD", entityName: "Ada" })]);
  });

  it("flags a vendor's staff passes and says how many were already in", async () => {
    const r = await recordPaymentDispute("SP", "charge.dispute.create", {}, NOW);
    expect(r).toEqual({ outcome: "flagged", status: "open", tickets: 2, admitted: 1 });
    expect(String(logs()[0].details)).toContain("1 had already been checked in");
  });

  it("logs reminders only once, and a late reminder never reopens a resolved dispute", async () => {
    await recordPaymentDispute("ORD", "charge.dispute.create", {}, NOW);
    await recordPaymentDispute("ORD", "charge.dispute.remind", {}, NOW + 1);
    expect(logs()).toHaveLength(1);
    await recordPaymentDispute("ORD", "charge.dispute.resolve", { resolution: "declined" }, NOW + 2);
    expect(fake.store.get("tickets/ORD")!.dispute).toMatchObject({ status: "won", resolution: "declined" });
    await recordPaymentDispute("ORD", "charge.dispute.remind", {}, NOW + 3);
    expect(fake.store.get("tickets/ORD")!.dispute).toMatchObject({ status: "won" });
    expect(logs()).toHaveLength(2);
  });

  it("only logs shop orders, and ignores payments it doesn't have", async () => {
    expect(await recordPaymentDispute("M1", "charge.dispute.create", {}, NOW)).toEqual({ outcome: "shop_order" });
    expect(await recordPaymentDispute("NOPE", "charge.dispute.create", {}, NOW)).toEqual({ outcome: "not_found" });
  });
});

describe("the gate and a disputed payment", () => {
  const staff = { id: "s1", name: "Tunde", kind: "staff" as const };

  it("refuses a ticket while its payment is disputed, without admitting it", async () => {
    await recordPaymentDispute("ORD", "charge.dispute.create", {}, NOW);
    expect(await confirmTicketScan("ORD-2", staff)).toMatchObject({ result: "disputed", dispute: "open", canOverride: false });
    expect(fake.store.get("tickets/ORD-2")!.status).toBe("paid");
  });

  it("refuses it after we lose, and admits it again after we win", async () => {
    await recordPaymentDispute("ORD", "charge.dispute.resolve", { resolution: "merchant-accepted" }, NOW);
    expect(await confirmTicketScan("ORD", staff)).toMatchObject({ result: "disputed", dispute: "lost" });
    await recordPaymentDispute("ORD", "charge.dispute.resolve", { resolution: "declined" }, NOW);
    expect(await confirmTicketScan("ORD", staff)).toMatchObject({ result: "confirmed" });
  });

  it("the time/day override alone doesn't let a disputed ticket in", async () => {
    await recordPaymentDispute("ORD", "charge.dispute.create", {}, NOW);
    expect(await confirmTicketScan("ORD", staff, undefined, { override: true, canOverride: true })).toMatchObject({ result: "disputed", canOverride: true });
  });

  it("an override holder can let it in, and the ticket records who", async () => {
    await recordPaymentDispute("ORD", "charge.dispute.create", {}, NOW);
    expect(await confirmTicketScan("ORD", staff, undefined, { overrideDispute: true })).toMatchObject({ result: "disputed" });
    const res = await confirmTicketScan("ORD", staff, undefined, { overrideDispute: true, canOverride: true });
    expect(res).toMatchObject({ result: "confirmed", disputeOverridden: true });
    expect(fake.store.get("tickets/ORD")).toMatchObject({ status: "confirmed", disputeOverride: { by: "Tunde", status: "open" } });
    expect(fake.store.get("tickets/ORD")!.entryOverride).toBeUndefined();
  });

  it("accepting the dispute doesn't wave through a wrong day: that is refused on its own", async () => {
    await recordPaymentDispute("ORD", "charge.dispute.create", {}, NOW);
    // NOW is a year before the event's day
    expect(await confirmTicketScan("ORD", staff, undefined, { overrideDispute: true, canOverride: true, now: NOW })).toMatchObject({ result: "wrong_event" });
  });
});
