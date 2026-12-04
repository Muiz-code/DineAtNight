import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeFirestore } from "./fakeFirestore";

let fake: ReturnType<typeof createFakeFirestore>;
vi.mock("@/lib/firebase-admin", () => ({ adminDb: () => fake.db }));
const { cancelRefundedPayment } = await import("@/lib/refunds");

const logs = () => [...fake.store.entries()].filter(([p]) => p.startsWith("admin_logs/")).map(([, d]) => d);

beforeEach(() => {
  fake = createFakeFirestore({
    // Ada bought 2 After Dark Pass, the second sent to Bo
    "tickets/ORD": { reference: "ORD", eventId: "ev", eventTitle: "DAN", name: "Ada", status: "paid", amount: 3_400_000, quantity: 1, orderQuantity: 2, ticketType: "After Dark Pass", guestReferences: ["ORD-2"] },
    "tickets/ORD-2": { reference: "ORD-2", eventId: "ev", eventTitle: "DAN", name: "Bo", status: "paid", amount: 0, quantity: 1, ticketType: "After Dark Pass", parentReference: "ORD" },
    "tickets/ONE": { reference: "ONE", eventId: "ev", eventTitle: "DAN", name: "Cy", status: "confirmed", amount: 1_450_000, quantity: 1, ticketType: "Night Market Pass" },
    // A vendor paid for 2 staff passes
    "vendor_staff_orders/SP": { reference: "SP", offerId: "v1__ev", status: "paid", amountKobo: 2_000_000, staff: [{}, {}], brandName: "Suya Spot", eventTitle: "DAN", payerName: "Chidi", ticketReferences: ["SP", "SP-2"] },
    "vendor_staff_passes/v1__ev": { limit: 5, issued: 2 },
    "tickets/SP": { reference: "SP", kind: "vendor_staff", name: "Dayo", status: "paid", amount: 1_000_000 },
    "tickets/SP-2": { reference: "SP-2", kind: "vendor_staff", name: "Eze", status: "paid", amount: 1_000_000 },
    "merch_orders/M1": { reference: "M1", status: "paid", total: 15000, name: "Eve" },
  });
});

describe("cancelRefundedPayment", () => {
  it("cancels the whole order on a full refund (Paystack's charge included), keeping a copy", async () => {
    const r = await cancelRefundedPayment("ORD", 3_461_929, "Paystack refund");
    expect(r).toEqual({ outcome: "cancelled", tickets: 2, names: ["Ada", "Bo"] });
    expect(fake.store.has("tickets/ORD")).toBe(false);
    expect(fake.store.has("tickets/ORD-2")).toBe(false);
    expect(fake.store.get("refunded_tickets/ORD")).toMatchObject({ name: "Ada", amount: 3_400_000, cancelledBy: "Paystack refund (automatic)" });
    expect(fake.store.get("refunded_tickets/ORD-2")).toMatchObject({ name: "Bo", parentReference: "ORD" });
    expect(logs()).toEqual([expect.objectContaining({ action: "CANCEL_REFUNDED_TICKET", entityId: "ORD" })]);
  });

  it("is safe to run twice", async () => {
    await cancelRefundedPayment("ONE", 1_450_000, "Paystack refund");
    expect(await cancelRefundedPayment("ONE", 1_450_000, "Paystack check")).toEqual({ outcome: "already" });
  });

  it("notes that a ticket had already been checked in", async () => {
    await cancelRefundedPayment("ONE", 1_450_000, "Paystack refund");
    expect(logs()[0].details).toContain("already been checked in");
  });

  it("cancels nothing on a partial refund, until the refunds add up to the price", async () => {
    expect(await cancelRefundedPayment("ORD", 1_700_000, "Paystack refund")).toEqual({ outcome: "partial", refundedKobo: 1_700_000, priceKobo: 3_400_000 });
    expect(fake.store.get("tickets/ORD")).toMatchObject({ status: "paid", refundedKobo: 1_700_000 });
    expect(logs()[0]).toMatchObject({ action: "PARTIAL_REFUND" });
    expect(await cancelRefundedPayment("ORD", 1_700_000, "Paystack refund")).toMatchObject({ outcome: "cancelled", tickets: 2 });
  });

  it("cancels a vendor's staff passes and gives them back to the allowance", async () => {
    expect(await cancelRefundedPayment("SP", 2_000_000, "Paystack refund")).toEqual({ outcome: "cancelled", tickets: 2, names: ["Dayo", "Eze"] });
    expect(fake.store.has("tickets/SP")).toBe(false);
    expect(fake.store.has("tickets/SP-2")).toBe(false);
    expect(fake.store.get("vendor_staff_passes/v1__ev")).toMatchObject({ issued: 0 });
    expect(fake.store.get("vendor_staff_orders/SP")).toMatchObject({ status: "refunded", refundedKobo: 2_000_000 });
    expect(await cancelRefundedPayment("SP", 2_000_000, "Paystack refund")).toEqual({ outcome: "already" });
  });

  it("only logs shop orders, and ignores payments it doesn't know", async () => {
    expect(await cancelRefundedPayment("M1", 1_500_000, "Paystack refund")).toEqual({ outcome: "shop_order" });
    expect(fake.store.get("merch_orders/M1")).toMatchObject({ status: "paid" });
    expect(logs()[0]).toMatchObject({ action: "SHOP_ORDER_REFUNDED" });
    expect(await cancelRefundedPayment("NOPE", 100, "Paystack refund")).toEqual({ outcome: "not_found" });
  });
});
