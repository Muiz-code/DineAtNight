import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeFirestore } from "./fakeFirestore";

let fake: ReturnType<typeof createFakeFirestore>;
vi.mock("@/lib/firebase-admin", () => ({ adminDb: () => fake.db }));
const { comparePayments, loadSitePayments, fetchPaystackSuccesses, fetchSettlements, runPaystackCheck } = await import("@/lib/paystackCheck");

const tx = (reference: string, amount: number, fees = 0, requested: number | null = null) => ({ reference, amount, fees, requested, paidAt: "2026-12-04T09:31:52Z", email: "a@x.com" });
const site = (reference: string, amount: number, status: "paid" | "pending" = "paid", eventDeleted = false) => ({ reference, amount, status, what: "1× VIP", name: "Ada", eventDeleted });

describe("comparePayments", () => {
  it("matches when every payment agrees, and adds up fees", () => {
    const c = comparePayments([tx("A", 5_000_000, 75_000), tx("B", 1_700_000, 35_500)], [site("A", 5_000_000), site("B", 1_700_000)]);
    expect(c).toMatchObject({ matched: 2, issues: [], paystack: { count: 2, amount: 6_700_000, fees: 110_500 }, site: { count: 2, amount: 6_700_000 } });
  });

  it("matches when the buyer paid Paystack's charge on top of the price", () => {
    // ₦50,000 ticket: buyer paid ₦50,862.95, Paystack kept ₦862.95
    const c = comparePayments([tx("A", 5_086_295, 86_295), tx("B", 1_736_041, 36_041, 1_700_000)], [site("A", 5_000_000), site("B", 1_700_000)]);
    expect(c).toMatchObject({ matched: 2, issues: [], paystack: { amount: 6_822_336, fees: 122_336, charges: 122_336 } });
  });

  it("counts fees that came out of the price when the buyer didn't pay Paystack's charge", () => {
    const c = comparePayments([tx("A", 5_086_295, 86_295, 5_000_000), tx("B", 1_450_000, 31_750, 1_450_000)], [site("A", 5_000_000), site("B", 1_450_000)]);
    expect(c.feesFromPrice).toMatchObject({ count: 1, amount: 31_750, items: [{ reference: "B", price: 1_450_000, fee: 31_750, name: "Ada", paidOutOn: null }] });
    expect(c.paystack.amount - c.paystack.fees).toBe(6_418_250); // payout: ₦31,750 under the prices
  });

  it("tracks which payments Paystack has paid out to the bank, without flagging the rest", () => {
    const settled = new Map([
      ["A", { settlementId: "s1", date: "2026-12-02T12:00:00Z", paidOut: true }],
      ["B", { settlementId: "s2", date: "2026-12-04T12:00:00Z", paidOut: false }], // payout on its way
    ]);
    const c = comparePayments(
      [tx("A", 5_086_295, 86_295, 5_000_000), tx("B", 1_736_041, 36_041, 1_700_000), tx("C", 1_450_000, 31_750, 1_450_000)],
      [site("A", 5_000_000), site("B", 1_700_000), site("C", 1_450_000)],
      false,
      { byReference: settled, list: [] },
    );
    expect(c.payouts).toMatchObject({ paidOut: { count: 1, amount: 5_000_000, lastDate: "2026-12-02T12:00:00Z" }, waiting: { count: 2, amount: 1_700_000 + 1_418_250 } });
    expect(c.issues).toEqual([]);
    expect(comparePayments([], []).payouts).toBeNull();
  });

  it("still catches a real price difference with charges passed on", () => {
    const c = comparePayments([tx("A", 5_086_295, 86_295)], [site("A", 1_700_000)]);
    expect(c.issues).toEqual([expect.objectContaining({ kind: "amount_differs" })]);
  });

  it("leaves deleted events' sales that Paystack never had out, as old tests", () => {
    const c = comparePayments([tx("REAL", 100)], [site("REAL", 100, "paid", true), site("TEST", 5_000, "paid", true), site("GONE", 1_450_000)]);
    expect(c.deletedTests).toEqual({ count: 1, amount: 5_000 });
    expect(c.site).toEqual({ count: 2, amount: 1_450_100 });
    expect(c.issues).toEqual([expect.objectContaining({ kind: "not_on_paystack", reference: "GONE" })]);
  });

  it("flags money taken on Paystack for a checkout the site never marked paid", () => {
    const c = comparePayments([tx("A", 5_000_000)], [site("A", 5_000_000, "pending")]);
    expect(c.issues).toEqual([expect.objectContaining({ kind: "not_marked_paid", reference: "A", paystackAmount: 5_000_000, email: "a@x.com" })]);
    expect(c.site.amount).toBe(0);
  });

  it("flags site payments Paystack has no record of, and different amounts", () => {
    const c = comparePayments([tx("A", 5_000_000)], [site("A", 4_000_000), site("T", 1_450_000)]);
    expect(c.issues.map((i) => i.kind).sort()).toEqual(["amount_differs", "not_on_paystack"]);
  });

  it("keeps other Paystack payments out of the totals", () => {
    const c = comparePayments([tx("A", 100), tx("ELSEWHERE", 999)], [site("A", 100)]);
    expect(c).toMatchObject({ matched: 1, issues: [], other: { count: 1, amount: 999 }, paystack: { amount: 100 } });
  });

  it("doesn't call older site payments missing when only the newest Paystack pages were read", () => {
    expect(comparePayments([tx("A", 100)], [site("A", 100), site("OLD", 200)], true).issues).toEqual([]);
  });

  it("ignores pending checkouts Paystack never charged", () => {
    expect(comparePayments([], [site("P", 100, "pending")]).issues).toEqual([]);
  });
});

describe("loadSitePayments", () => {
  beforeEach(() => {
    fake = createFakeFirestore({
      "tickets/ORD": { reference: "ORD", name: "Ada", status: "confirmed", amount: 3_400_000, quantity: 1, orderQuantity: 2, ticketType: "After Dark Pass", guestReferences: ["ORD-2"] },
      "tickets/ORD-2": { reference: "ORD-2", name: "Bo", status: "paid", amount: 0, quantity: 1, parentReference: "ORD" },
      "tickets/FREE": { reference: "FREE", name: "Cy", status: "paid", amount: 0, quantity: 1 },
      "tickets/PEND": { reference: "PEND", name: "Di", status: "pending", amount: 1_450_000, quantity: 1, ticketType: "Night Market Pass" },
      "tickets/SP": { reference: "SP", kind: "vendor_staff", status: "paid", amount: 1_000_000, quantity: 1 },
      "tickets/SP-2": { reference: "SP-2", kind: "vendor_staff", status: "paid", amount: 1_000_000, quantity: 1 },
      "vendor_staff_orders/SP": { reference: "SP", status: "paid", amountKobo: 2_000_000, staff: [{}, {}], brandName: "Suya Spot", payerName: "Chidi" },
      "merch_orders/M1": { reference: "M1", status: "paid", total: 15000, name: "Eve" },
      "tickets/OLD": { reference: "OLD", eventId: "gone", name: "Fay", status: "paid", amount: 500_000, quantity: 1 },
      "events/ev": { title: "DAN" },
    });
  });

  it("gives one entry per Paystack payment", async () => {
    const list = await loadSitePayments();
    const by = Object.fromEntries(list.map((p) => [p.reference, p]));
    expect(Object.keys(by).sort()).toEqual(["M1", "OLD", "ORD", "PEND", "SP"]);
    expect(by.OLD.eventDeleted).toBe(true);
    expect(by.ORD).toMatchObject({ amount: 3_400_000, status: "paid", what: "2× After Dark Pass" });
    expect(by.PEND).toMatchObject({ status: "pending" });
    expect(by.SP).toMatchObject({ amount: 2_000_000, what: "2 staff passes · Suya Spot", name: "Chidi" });
    expect(by.M1).toMatchObject({ amount: 1_500_000, what: "Shop order" });
  });
});

describe("fetchPaystackSuccesses", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("reads every page", async () => {
    vi.stubEnv("PAYSTACK_SECRET_KEY", "sk_test_x");
    const page = (n: number, count: number) => ({
      status: true,
      data: Array.from({ length: count }, (_, i) => ({ status: "success", reference: `R${n}-${i}`, amount: 100, fees: 2, requested_amount: 98, paid_at: "2026-12-04T09:00:00Z", customer: { email: "a@x.com" } })),
      meta: { pageCount: 2 },
    });
    const fetchMock = vi.fn(async (url: string) => ({ ok: true, status: 200, json: async () => (url.includes("page=1") ? page(1, 100) : page(2, 3)) }));
    vi.stubGlobal("fetch", fetchMock);
    const { txs, truncated } = await fetchPaystackSuccesses();
    expect(txs).toHaveLength(103);
    expect(txs[0]).toMatchObject({ amount: 100, fees: 2, requested: 98 });
    expect(truncated).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0][0])).toContain("status=success");
  });

  it("fails loudly when Paystack refuses", async () => {
    vi.stubEnv("PAYSTACK_SECRET_KEY", "sk_test_x");
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 401, json: async () => ({ status: false, message: "Invalid key" }) })));
    await expect(fetchPaystackSuccesses()).rejects.toThrow(/401.*Invalid key/);
  });
});

describe("fetchSettlements", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("maps each payment to the payout it went out in", async () => {
    vi.stubEnv("PAYSTACK_SECRET_KEY", "sk_test_x");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const json = url.includes("/settlement/11/transactions")
          ? { status: true, data: [{ reference: "A" }, { reference: "B" }], meta: { pageCount: 1 } }
          : url.includes("/settlement/12/transactions")
            ? { status: true, data: [{ reference: "C" }], meta: { pageCount: 1 } }
            : {
                status: true,
                data: [
                  { id: 11, status: "success", settlement_date: "2026-12-02T00:00:00Z", total_amount: 6_700_000, total_fees: 0 },
                  { id: 12, status: "processing", settlement_date: "2026-12-04T00:00:00Z", total_amount: 1_450_000, total_fees: 0 },
                ],
                meta: { pageCount: 1 },
              };
        return { ok: true, status: 200, json: async () => json };
      }),
    );
    const { byReference, list } = await fetchSettlements();
    expect(byReference.get("A")).toEqual({ settlementId: "11", date: "2026-12-02T00:00:00Z", paidOut: true });
    expect(byReference.get("C")).toMatchObject({ paidOut: false });
    expect(list.map((p) => [p.id, p.payments])).toEqual([["12", 1], ["11", 2]]); // newest first
  });
});

describe("runPaystackCheck: refunds", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("cancels tickets Paystack shows as refunded, and leaves them out of the result", async () => {
    vi.stubEnv("PAYSTACK_SECRET_KEY", "sk_test_x");
    fake = createFakeFirestore({
      "events/ev": { title: "DAN" },
      "tickets/OK": { reference: "OK", eventId: "ev", eventTitle: "DAN", name: "Ada", status: "paid", amount: 1_700_000, quantity: 1, ticketType: "After Dark Pass" },
      "tickets/REF": { reference: "REF", eventId: "ev", eventTitle: "DAN", name: "Fife", status: "paid", amount: 1_450_000, quantity: 1, ticketType: "Night Market Pass" },
      "tickets/FAIL": { reference: "FAIL", eventId: "ev", eventTitle: "DAN", name: "Gbenga", status: "paid", amount: 1_450_000, quantity: 1, ticketType: "Night Market Pass" },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const json = url.includes("/settlement")
          ? { status: true, data: [], meta: { pageCount: 1 } }
          : url.includes("/transaction/verify/REF")
          ? { status: true, data: { status: "reversed", amount: 1_472_335 } }
          : url.includes("/transaction/verify/FAIL")
            ? { status: true, data: { status: "failed", amount: 1_472_335 } }
            : { status: true, data: [{ status: "success", reference: "OK", amount: 1_736_041, fees: 36_041, requested_amount: 1_700_000 }], meta: { pageCount: 1 } };
        return { ok: true, status: 200, json: async () => json };
      }),
    );
    const c = await runPaystackCheck();
    expect(c.cancelled).toEqual([expect.objectContaining({ reference: "REF", name: "Fife", amount: 1_450_000 })]);
    expect(fake.store.has("tickets/REF")).toBe(false);
    expect(fake.store.get("refunded_tickets/REF")).toMatchObject({ cancelledBy: "Paystack check (automatic)" });
    expect(c.site).toEqual({ count: 2, amount: 3_150_000 });
    expect(c.issues).toEqual([expect.objectContaining({ kind: "not_on_paystack", reference: "FAIL", paystackStatus: "failed" })]);
    expect(fake.store.get("tickets/FAIL")).toMatchObject({ status: "paid" }); // a failed payment isn't a refund: left for a person
    expect(c.payouts).toMatchObject({ paidOut: { count: 0 }, waiting: { count: 1, amount: 1_700_000 } });
  });
});
