import { describe, expect, it } from "vitest";
import type { DanVendor } from "@/lib/firestore";
import {
  DEFAULT_EXPORT_COLUMNS,
  NO_EVENT,
  buildVendorExport,
  columnWidths,
  filterVendorsForExport,
  vendorCategoryOptions,
  vendorEventGroups,
} from "@/lib/vendorExport";

const v = (o: Partial<DanVendor>): DanVendor =>
  ({ brandName: "B", ownerName: "O", email: "e@x.com", phone: "1", description: "", imageUrl: "", status: "approved", ...o }) as DanVendor;

const vendors = [
  v({ brandName: "Cafe", categories: ["Drinks"], events: ["Dine At Night 3"], package: "mini_market" }),
  v({ brandName: "Grill", categories: ["Food", "Drinks"], events: ["dine at night 3"] }),
  v({ brandName: "Cake", category: "Dessert", events: ["Dineatnight 3", "Brunch Club"] }),
  v({ brandName: "Pie", categories: ["Dessert"], status: "pending" }),
];

describe("vendor export", () => {
  it("groups hand-typed event names, preferring the real event title", () => {
    const groups = vendorEventGroups(vendors, ["Dine at Night 3"]);
    expect(groups).toEqual([
      { key: "dineatnight3", label: "Dine at Night 3", count: 3 },
      { key: "brunchclub", label: "Brunch Club", count: 1 },
      { key: NO_EVENT, label: "No event", count: 1 },
    ]);
  });

  it("filters by status, category (any match, old single category too) and event", () => {
    const names = (f: Parameters<typeof filterVendorsForExport>[1]) => filterVendorsForExport(vendors, f).map((x) => x.brandName);
    expect(names({ statuses: ["approved"], categories: [], events: [] })).toEqual(["Cafe", "Grill", "Cake"]);
    expect(names({ statuses: [], categories: ["Drinks"], events: [] })).toEqual(["Cafe", "Grill"]);
    expect(names({ statuses: [], categories: ["Dessert"], events: [] })).toEqual(["Cake", "Pie"]);
    expect(names({ statuses: [], categories: [], events: ["brunchclub"] })).toEqual(["Cake"]);
    expect(names({ statuses: [], categories: [], events: [NO_EVENT] })).toEqual(["Pie"]);
    expect(vendorCategoryOptions(vendors)).toEqual([
      { name: "Drinks", count: 2 }, { name: "Dessert", count: 2 }, { name: "Food", count: 1 },
    ]);
  });

  it("default columns leave out On Site and Registered", () => {
    const groups = vendorEventGroups(vendors, ["Dine at Night 3"]);
    const [sheet] = buildVendorExport(vendors.slice(0, 1), { columns: DEFAULT_EXPORT_COLUMNS, splitByEvent: false, eventGroups: groups });
    expect(sheet.header).toEqual(["Brand", "Owner", "Email", "Phone", "Instagram", "Categories", "Event", "Status", "Package"]);
    expect(sheet.rows[0]).toEqual(["Cafe", "O", "e@x.com", "1", "", "Drinks", "Dine at Night 3", "Approved", "Mini Market"]);
  });

  it("one sheet per event: a vendor in two events is on both; chosen events limit the sheets", () => {
    const groups = vendorEventGroups(vendors, ["Dine at Night 3"]);
    const all = buildVendorExport(vendors, { columns: ["brand"], splitByEvent: true, eventGroups: groups });
    expect(all.map((s) => [s.name, s.rows.flat()])).toEqual([
      ["Dine at Night 3", ["Cafe", "Grill", "Cake"]],
      ["Brunch Club", ["Cake"]],
      ["No event", ["Pie"]],
    ]);
    const one = buildVendorExport(vendors, { columns: ["brand"], splitByEvent: true, eventGroups: groups, events: ["brunchclub"] });
    expect(one.map((s) => s.name)).toEqual(["Brunch Club"]);
  });

  it("sheet names are valid for Excel and unique", () => {
    const groups = [
      { key: "a", label: "Dine at Night: Edition 3 / Lagos Special" },
      { key: "b", label: "Dine at Night: Edition 3 / Lagos Special!" },
    ];
    const vs = [v({ events: ["a"] }), v({ events: ["b"] })];
    const names = buildVendorExport(vs, { columns: ["brand"], splitByEvent: true, eventGroups: groups }).map((s) => s.name);
    expect(names.every((n) => n.length <= 31 && !/[:\\/?*[\]]/.test(n))).toBe(true);
    expect(new Set(names).size).toBe(2);
  });

  it("columns are sized to their longest value, capped", () => {
    const widths = columnWidths({ name: "x", header: ["Brand", "Email"], rows: [["Cafe", "a-very-long-email@example.com"], ["X".repeat(100), "b"]] });
    expect(widths).toEqual([60, 31]);
  });
});

/* ── Weeks (registered / approved) ── */
import { lagosWeekStart, vendorWeekOptions } from "@/lib/vendorExport";
import { editionNumber, eventFixGroups, fixedVendorEvents } from "@/lib/vendorEvents";

const at = (iso: string) => ({ seconds: Date.parse(iso) / 1000 }) as DanVendor["submittedAt"];

describe("vendor weeks", () => {
  it("weeks run Monday to Sunday in Lagos time", () => {
    // Sunday 29 Nov 2026 23:30 Lagos (22:30 UTC) is still the week of Mon 23 Nov
    expect(lagosWeekStart(Date.parse("2026-11-29T22:30:00Z"))).toBe(Date.parse("2026-11-22T23:00:00Z"));
    // Monday 30 Nov 2026 00:30 Lagos (23:30 UTC Sunday) starts a new week
    expect(lagosWeekStart(Date.parse("2026-11-29T23:30:00Z"))).toBe(Date.parse("2026-11-29T23:00:00Z"));
  });

  it("filters and counts by week registered or approved, newest first", () => {
    const now = Date.parse("2026-12-03T12:00:00Z"); // Thu 3 Dec
    const vs = [
      v({ brandName: "Old", submittedAt: at("2026-11-02T10:00:00Z"), status: "pending" }),
      v({ brandName: "Mon", submittedAt: at("2026-12-01T09:00:00Z"), status: "pending" }),
      v({ brandName: "Wed", submittedAt: at("2026-11-20T09:00:00Z"), reviewedAt: at("2026-12-02T09:00:00Z") }),
      v({ brandName: "Direct", submittedAt: at("2026-11-25T09:00:00Z"), reviewedAt: null }),
    ];
    const reg = vendorWeekOptions(vs, "registered", now);
    expect(reg.map((w) => [w.label, w.count])).toEqual([
      ["This week", 1], ["Last week", 1], ["16 – 22 Nov", 1], ["2 – 8 Nov", 1],
    ]);
    const thisWeek = reg[0].start;
    const names = (basis: "registered" | "approved", weeks: number[]) =>
      filterVendorsForExport(vs, { statuses: [], categories: [], events: [], dateBasis: basis, weeks }).map((x) => x.brandName);
    expect(names("registered", [thisWeek])).toEqual(["Mon"]);
    expect(names("approved", [thisWeek])).toEqual(["Wed"]); // approved this week, registered earlier
    expect(names("approved", [])).toEqual(["Wed", "Direct", "Mon", "Old"]); // newest approval first; not approved last, newest registration first
  });
});

/* ── Fix event names ── */
describe("matching vendors' event names to real events", () => {
  const events = [
    { title: "Dine At Night - Edition 2", dateMs: Date.parse("2026-07-01T18:00:00Z") },
    { title: "Dine at Night - Edition 3", dateMs: Date.parse("2026-12-20T18:00:00Z") },
  ];
  const vs = [
    v({ id: "a", brandName: "A", events: ["Dine At Night - Edition 2"] }), // already right
    v({ id: "b", brandName: "B", events: ["Dine at Night 2"], submittedAt: at("2026-11-01T00:00:00Z") }),
    v({ id: "c", brandName: "C", events: ["Dine At Night - 2nd Edition"] }),
    v({ id: "d", brandName: "D", events: ["Dine at Night"], submittedAt: at("2026-06-01T00:00:00Z") }),
    v({ id: "e", brandName: "E", events: ["dine at night"], submittedAt: at("2026-11-01T00:00:00Z") }),
    v({ id: "f", brandName: "F", events: ["Dine at Night (December 2026)"], submittedAt: at("2026-11-10T00:00:00Z") }),
    v({ id: "g", brandName: "G", events: [], submittedAt: at("2026-11-12T00:00:00Z") }),
  ];

  it("reads edition numbers but not years", () => {
    expect(editionNumber("Dine at Night 2")).toBe(2);
    expect(editionNumber("Dine At Night - 2nd Edition")).toBe(2);
    expect(editionNumber("Dine at Night (December 2026)")).toBeNull();
    expect(editionNumber("Dine at Night 2026")).toBeNull();
  });

  it("lists only names that don't match, with sensible suggestions", () => {
    const groups = eventFixGroups(vs, events);
    expect(groups.map((g) => [g.spellings[0] ?? "(none)", g.vendors.map((x) => x.id), g.suggested])).toEqual([
      ["Dine at Night", ["d", "e"], { kind: "byDate" }], // registered before Ed. 2 and before Ed. 3
      ["Dine at Night 2", ["b"], { kind: "event", title: "Dine At Night - Edition 2" }],
      ["Dine At Night - 2nd Edition", ["c"], { kind: "event", title: "Dine At Night - Edition 2" }],
      ["Dine at Night (December 2026)", ["f"], { kind: "event", title: "Dine at Night - Edition 3" }],
      ["(none)", ["g"], { kind: "event", title: "Dine at Night - Edition 3" }],
    ]);
  });

  it("applies choices without touching vendors that are already right", () => {
    const choices = Object.fromEntries(eventFixGroups(vs, events).map((g) => [g.key, g.suggested]));
    const out = Object.fromEntries(vs.map((x) => [x.id, fixedVendorEvents(x, choices, events)]));
    expect(out).toEqual({
      a: null,
      b: ["Dine At Night - Edition 2"],
      c: ["Dine At Night - Edition 2"],
      d: ["Dine At Night - Edition 2"],
      e: ["Dine at Night - Edition 3"],
      f: ["Dine at Night - Edition 3"],
      g: ["Dine at Night - Edition 3"],
    });
    // Two names that become the same event are kept once; "keep" and "remove" work
    const both = v({ events: ["Dine at Night 2", "Dine At Night - Edition 2", "Brunch"] });
    expect(fixedVendorEvents(both, { dineatnight2: { kind: "event", title: "Dine At Night - Edition 2" }, brunch: { kind: "remove" } }, events))
      .toEqual(["Dine At Night - Edition 2"]);
    expect(fixedVendorEvents(both, { brunch: { kind: "keep" } }, events)).toBeNull();
  });
});

/* ── Per-event counts on the Vendors page ── */
import { eventVendorSummary } from "@/lib/vendorEvents";

describe("per-event vendor counts", () => {
  it("splits approved into first-time / returning and counts pending re-applications", () => {
    const ed3 = "Dine at Night - Edition 3";
    const ed2 = "Dine At Night - Edition 2";
    const vs = [
      v({ status: "approved", events: [ed3] }), // first-time, approved
      v({ status: "approved", events: [ed2, ed3], reapplyCount: 1 }), // came back, approved again
      v({ status: "pending", events: [ed2, ed3], reapplyCount: 1 }), // re-applied, waiting
      v({ status: "pending", events: [ed3] }), // new application
      v({ status: "declined", events: [ed3] }),
      v({ status: "approved", events: [ed2] }), // only Edition 2: not counted
    ];
    expect(eventVendorSummary(vs, "dineatnightedition3")).toEqual({
      total: 5, approved: 2, approvedNew: 1, approvedReturning: 1, pending: 2, pendingReturning: 1, declined: 1,
    });
  });
});

/* ── Names that match an event that had already happened; returning by brand/email ── */
import { returningVendorIds } from "@/lib/vendorEvents";

describe("stale event names and returning vendors", () => {
  const events = [
    { title: "Dine at Night", dateMs: Date.parse("2025-12-14T18:00:00Z") },
    { title: "Dine At Night - Edition 2", dateMs: Date.parse("2026-12-17T18:00:00Z") },
  ];
  const reviewed = at("2026-11-01T00:00:00Z");
  const vs = [
    // Added by an admin with "Add Vendor" for the 2025 event (approved, no review time): trusted
    v({ id: "old", brandName: "Topsis", email: "t@x.com", events: ["Dine at Night"], submittedAt: at("2026-03-17T08:00:00Z"), reviewedAt: null }),
    // Applied in Oct 2026 and typed "Dine at night": meant Edition 2
    v({ id: "late", brandName: "Bekiri", email: "b@x.com", events: ["Dine at night"], submittedAt: at("2026-10-07T00:00:00Z"), reviewedAt: reviewed }),
    v({ id: "late2", brandName: "Riot", email: "r@x.com", status: "declined", events: ["Dine at Night"], submittedAt: at("2026-10-24T00:00:00Z"), reviewedAt: reviewed }),
    // Same brand again, for Edition 2
    v({ id: "again", brandName: "TOPSIS ", email: "other@x.com", events: ["Dine At Night - Edition 2"], submittedAt: at("2026-10-24T00:00:00Z"), reviewedAt: reviewed }),
    // Different name, same email as an older record
    v({ id: "email", brandName: "Topsis Burger Lab", email: "T@x.com ", events: ["Dine At Night - Edition 2"], submittedAt: at("2026-10-25T00:00:00Z"), reviewedAt: reviewed }),
  ];

  it("flags names whose event had already happened, except admin-added records", () => {
    const groups = eventFixGroups(vs, events);
    expect(groups.map((g) => [g.reason, g.vendors.map((x) => x.id), g.suggested])).toEqual([
      ["after", ["late", "late2"], { kind: "event", title: "Dine At Night - Edition 2" }],
    ]);
    const choices = Object.fromEntries(groups.map((g) => [g.key, g.suggested]));
    expect(vs.map((x) => fixedVendorEvents(x, choices, events))).toEqual([
      null, ["Dine At Night - Edition 2"], ["Dine At Night - Edition 2"], null, null,
    ]);
  });

  it("finds returning vendors by brand name or email across records", () => {
    expect([...returningVendorIds(vs)].sort()).toEqual(["again", "email"]);
    const s = eventVendorSummary(vs, "dineatnightedition2", returningVendorIds(vs));
    expect(s).toMatchObject({ total: 2, approved: 2, approvedReturning: 2, approvedNew: 0 });
  });
});
