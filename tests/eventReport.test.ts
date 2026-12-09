import { describe, expect, it } from "vitest";
import { buildEventReport } from "@/lib/eventReport";
import type { DanTicket } from "@/lib/firestore";

const at = (iso: string) => ({ seconds: Date.parse(iso) / 1000 }) as unknown as DanTicket["confirmedAt"];
const tunde = { id: "s1", name: "Tunde", kind: "staff" as const };
const kemi = { id: "s2", name: "Kemi", kind: "staff" as const };
const t = (over: Partial<DanTicket>): DanTicket =>
  ({ reference: Math.random().toString(36).slice(2), eventId: "ev", eventTitle: "DAN", name: "X", email: "x@x.com", quantity: 1, amount: 0, status: "paid", ...over }) as DanTicket;

const event = { ticketTypes: [{ name: "Night Market Pass", price: 14500 }, { name: "After Dark", price: 17000 }, { name: "VIP", price: 50000 }] };

describe("buildEventReport", () => {
  const tickets = [
    // Online: a group QR for 4, checked in by Tunde
    t({ ticketType: "Night Market Pass", quantity: 4, amount: 5_800_000, status: "confirmed", confirmedBy: tunde, confirmedAt: at("2026-12-17T16:10:00Z") }),
    // Online split order: buyer + guest (payment on the buyer only); guest checked in by Kemi
    t({ reference: "ORD", ticketType: "After Dark", amount: 3_400_000, guestReferences: ["ORD-2"] }),
    t({ reference: "ORD-2", ticketType: "After Dark", parentReference: "ORD", status: "confirmed", confirmedBy: kemi, confirmedAt: at("2026-12-17T19:30:00Z"), entryOverride: { reason: "early", by: "Kemi", at: 0 } }),
    // At the door
    t({ ticketType: "After Dark", soldAtGate: true, amount: 2_000_000, status: "confirmed", confirmedBy: tunde, confirmedAt: at("2026-12-17T21:00:00Z") }),
    // Vendor staff passes
    t({ kind: "vendor_staff", brandName: "Suya Co", amount: 500_000, status: "confirmed", confirmedBy: kemi, confirmedAt: at("2026-12-17T15:00:00Z") }),
    t({ kind: "vendor_staff", brandName: "Suya Co", amount: 500_000 }),
    // Checked in before agents were recorded
    t({ ticketType: "VIP", amount: 5_000_000, status: "confirmed" }),
    // Not a sale: ignored
    t({ ticketType: "VIP", amount: 5_000_000, status: "pending" }),
  ];
  const report = buildEventReport(tickets, event);
  const row = (label: string) => report.rows.find((r) => r.label === label)!;

  it("splits every ticket type by online and at the door, in the event's order", () => {
    expect(report.rows.map((r) => r.label)).toEqual(["Night Market Pass", "After Dark", "VIP", "Vendor staff passes", "Total"]);
    expect(row("Night Market Pass").online).toEqual({ people: 4, checkedIn: 4, revenueKobo: 5_800_000 });
    expect(row("After Dark").online).toEqual({ people: 2, checkedIn: 1, revenueKobo: 3_400_000 });
    expect(row("After Dark").door).toEqual({ people: 1, checkedIn: 1, revenueKobo: 2_000_000 });
    expect(row("After Dark").total).toEqual({ people: 3, checkedIn: 2, revenueKobo: 5_400_000 });
    expect(report.doorSales).toBe(true);
  });

  it("keeps vendor staff passes in their own row, never at the door", () => {
    expect(row("Vendor staff passes")).toMatchObject({ door: null, total: { people: 2, checkedIn: 1, revenueKobo: 1_000_000 } });
  });

  it("totals everything, staff passes included, and ignores unfinished checkouts", () => {
    expect(row("Total").total).toEqual({ people: 10, checkedIn: 8, revenueKobo: 17_200_000 });
    expect(row("Total").door).toEqual({ people: 1, checkedIn: 1, revenueKobo: 2_000_000 });
  });

  it("sums each gate agent's work, with first and last scan and overrides", () => {
    expect(report.agents.map((a) => [a.name, a.tickets, a.people, a.overrides])).toEqual([
      ["Tunde", 2, 5, 0],
      ["Kemi", 2, 2, 1],
      ["Not recorded", 1, 1, 0],
    ]);
    const k = report.agents.find((a) => a.name === "Kemi")!;
    expect([k.firstMs, k.lastMs]).toEqual([Date.parse("2026-12-17T15:00:00Z"), Date.parse("2026-12-17T19:30:00Z")]);
  });

  it("handles a single-price event with no ticket types", () => {
    const r = buildEventReport([t({ amount: 1_000_000 })], { ticketTypes: [] });
    expect(r.rows.map((x) => x.label)).toEqual(["Standard", "Total"]);
    expect(r.doorSales).toBe(false);
  });
});

describe("withRoster", () => {
  const scanned = buildEventReport(
    [t({ status: "confirmed", quantity: 2, confirmedBy: { id: "s1", name: "Tunde", kind: "staff" }, confirmedAt: at("2026-12-17T16:00:00Z") })],
    { ticketTypes: [] },
  ).agents;

  it("lists every agent straight away, with zeros and their login status", async () => {
    const { withRoster } = await import("@/lib/eventReport");
    const rows = withRoster(scanned, [
      { id: "s1", name: "Tunde", kind: "staff", status: "logged_in" },
      { id: "s2", name: "Kemi", kind: "staff", status: "code_issued" },
      { id: "s3", name: "Bayo", kind: "staff", status: "logged_out" },
      { id: "s4", name: "Gone", kind: "staff", status: "revoked" },
      { id: "admin_x", name: "Tami", kind: "admin", status: "logged_in" },
    ]);
    expect(rows.map((r) => [r.name, r.people, r.status])).toEqual([
      ["Tunde", 2, "logged_in"],
      ["Bayo", 0, "logged_out"],
      ["Kemi", 0, "code_issued"],
    ]);
  });
});

describe("scan log", () => {
  it("lists every check-in newest first, with ticket ID, holder, type, how it was bought and how many it admits", () => {
    const report = buildEventReport(
      [
        t({ reference: "GRP4", name: "Ada", ticketType: "VIP", quantity: 4, status: "confirmed", confirmedBy: tunde, confirmedAt: at("2026-12-17T16:00:00Z") }),
        t({ reference: "DOOR1", name: "Bo", ticketType: "After Dark", soldAtGate: true, status: "confirmed", confirmedBy: kemi, confirmedAt: at("2026-12-17T21:00:00Z"), entryOverride: { reason: "late", by: "Kemi", at: 0 } }),
        t({ reference: "STAFF1", name: "Cy", kind: "vendor_staff", brandName: "Suya Co", status: "confirmed", confirmedBy: kemi, confirmedAt: at("2026-12-17T15:00:00Z") }),
        t({ reference: "NOTYET", name: "Di", ticketType: "VIP" }),
      ],
      event,
    );
    expect(report.scans.map((s) => [s.reference, s.name, s.type, s.atDoor, s.people, s.agentName, s.override])).toEqual([
      ["DOOR1", "Bo", "After Dark", true, 1, "Kemi", "Let in late by Kemi"],
      ["GRP4", "Ada", "VIP", false, 4, "Tunde", null],
      ["STAFF1", "Cy", "Vendor staff · Suya Co", false, 1, "Kemi", null],
    ]);
  });
});
