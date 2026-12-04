import { describe, expect, it } from "vitest";
import type { DanTicket } from "@/lib/firestore";
import { lagosDayStart, niceTicks, salesByTier, salesOverTime } from "@/lib/salesStats";

// Lagos time (UTC+1) → a Firestore-like timestamp
const at = (iso: string) => ({ seconds: Date.parse(`${iso}+01:00`) / 1000 });

const tix = (rows: Partial<DanTicket & { at: string }>[]) =>
  rows.map((r, i) => ({
    eventId: "ev", eventTitle: "DAN", name: `P${i}`, email: "", phone: "", reference: `R${i}`,
    quantity: 1, amount: 0, status: "paid",
    ...r,
    purchasedAt: r.at ? at(r.at) : undefined,
  })) as unknown as DanTicket[];

describe("salesOverTime", () => {
  const tickets = tix([
    { at: "2026-12-01T23:30:00", amount: 5_000_000, ticketType: "VIP" },     // 1 Dec, late night Lagos
    { at: "2026-12-01T10:00:00", amount: 0, ticketType: "VIP" },             // a guest of that order
    { at: "2026-12-03T00:15:00", amount: 1_450_000, ticketType: "Night" },   // 3 Dec, just after midnight Lagos
    { at: "2026-12-03T12:00:00", amount: 1_450_000, status: "pending" },     // not paid
    { at: "2026-12-03T12:00:00", amount: 1_000_000, kind: "vendor_staff" },  // staff pass
    { at: "2026-12-03T12:00:00", amount: 9_900_000, eventId: "other" },
  ]);

  it("groups paid public tickets by Lagos day, filling the empty days", () => {
    const s = salesOverTime(tickets, "ev", { nowMs: Date.parse("2026-12-04T09:00:00+01:00") });
    expect(s.unit).toBe("day");
    expect(s.buckets.map((b) => [b.key, b.amount, b.tickets])).toEqual([
      ["2026-12-01", 50_000, 2],
      ["2026-12-02", 0, 0],
      ["2026-12-03", 14_500, 1],
      ["2026-12-04", 0, 0],
    ]);
    expect(s.totalAmount).toBe(64_500);
    expect(s.totalTickets).toBe(3);
  });

  it("stops at the event day once it has passed", () => {
    const s = salesOverTime(tickets, "ev", { nowMs: Date.parse("2027-01-20T09:00:00+01:00"), eventMs: Date.parse("2026-12-05T19:00:00+01:00") });
    expect(s.buckets.at(-1)?.key).toBe("2026-12-05");
  });

  it("groups by week (from Monday) when the run is long", () => {
    const s = salesOverTime(tickets, "ev", { nowMs: Date.parse("2026-12-04T09:00:00+01:00"), maxDays: 2 });
    expect(s.unit).toBe("week");
    expect(s.buckets.map((b) => [b.key, b.amount])).toEqual([["2026-11-30", 64_500]]);
  });

  it("is empty with no sales", () => {
    expect(salesOverTime(tickets, "none", { nowMs: Date.now() }).buckets).toEqual([]);
  });

  it("uses Lagos midnight", () => {
    expect(new Date(lagosDayStart(Date.parse("2026-12-03T00:15:00+01:00"))).toISOString()).toBe("2026-12-02T23:00:00.000Z");
  });
});

describe("salesByTier", () => {
  it("counts admissions and money per type, keeping the event's order and caps", () => {
    const rows = salesByTier(
      { id: "ev", totalTickets: 300, ticketTypes: [{ name: "Night", price: 14500, limit: 50 }, { name: "VIP", price: 50000 }] },
      tix([
        { ticketType: "VIP", amount: 5_000_000 },
        { ticketType: "VIP", amount: 0 },
        { ticketType: "Night", amount: 1_450_000 },
        { ticketType: "Old tier", amount: 100_000 },
        { ticketType: "Night", amount: 1_450_000, status: "pending" },
      ]),
    );
    expect(rows).toEqual([
      { name: "Night", sold: 1, limit: 50, amount: 14_500 },
      { name: "VIP", sold: 2, limit: null, amount: 50_000 },
      { name: "Old tier", sold: 1, limit: null, amount: 1_000 },
    ]);
  });

  it("uses the event's total as the cap when it has one price", () => {
    expect(salesByTier({ id: "ev", totalTickets: 100 }, tix([{ amount: 500_000 }]))).toEqual([{ name: "Ticket", sold: 1, limit: 100, amount: 5_000 }]);
  });
});

describe("niceTicks", () => {
  it("rounds the top up to a clean number", () => {
    expect(niceTicks(580_000)).toEqual([0, 200_000, 400_000, 600_000]);
    expect(niceTicks(90)).toEqual([0, 25, 50, 75, 100]);
    expect(niceTicks(0)).toEqual([0, 1]);
  });
});
