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
