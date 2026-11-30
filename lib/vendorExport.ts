/**
 * Vendor contact export (Admin → Vendors → Export).
 *
 * Pure helpers: which vendors match the chosen filters, how their events are
 * grouped, the rows/columns of each sheet, and column widths. The admin
 * page turns the result into an .xlsx with SheetJS. Nothing here writes to
 * Firestore — exporting never approves, publishes or emails anyone.
 */
import type { DanVendor } from "@/lib/firestore";
import { PACKAGE_LABELS } from "@/lib/vendorEmailTemplates";

/** Same as getVendorCategories in lib/firestore (kept here so this file has no Firebase import). */
function getVendorCategories(v: Pick<DanVendor, "categories" | "category">): string[] {
  return v.categories?.length ? v.categories : v.category ? [v.category] : [];
}

export type VendorExportColumn =
  | "brand" | "owner" | "email" | "phone" | "instagram" | "categories"
  | "events" | "status" | "package" | "onSite" | "registered" | "approved" | "description";

export const VENDOR_EXPORT_COLUMNS: { key: VendorExportColumn; label: string; default: boolean }[] = [
  { key: "brand", label: "Brand", default: true },
  { key: "owner", label: "Owner", default: true },
  { key: "email", label: "Email", default: true },
  { key: "phone", label: "Phone", default: true },
  { key: "instagram", label: "Instagram", default: true },
  { key: "categories", label: "Categories", default: true },
  { key: "events", label: "Event", default: true },
  { key: "status", label: "Status", default: true },
  { key: "package", label: "Package", default: true },
  { key: "onSite", label: "On Site", default: false },
  { key: "registered", label: "Registered", default: false },
  { key: "approved", label: "Approved On", default: false },
  { key: "description", label: "Description", default: false },
];

export const DEFAULT_EXPORT_COLUMNS: VendorExportColumn[] =
  VENDOR_EXPORT_COLUMNS.filter((c) => c.default).map((c) => c.key);

/** Key for the "no event" group / sheet. */
export const NO_EVENT = "__none__";
export const NO_EVENT_LABEL = "No event";

/**
 * Event names were sometimes typed by hand ("Dine at night", "Dineatnight"),
 * so group them ignoring case, spaces and punctuation.
 */
export function eventKey(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/** Event groups across the vendors: key → display name + vendor count. */
export function vendorEventGroups(
  vendors: DanVendor[],
  knownEventTitles: string[] = [],
): { key: string; label: string; count: number }[] {
  const known = new Map(knownEventTitles.map((t) => [eventKey(t), t]));
  const groups = new Map<string, { spellings: Map<string, number>; count: number }>();
  for (const v of vendors) {
    const keys = vendorEventKeys(v);
    for (const k of keys) {
      const g = groups.get(k) ?? { spellings: new Map(), count: 0 };
      g.count++;
      if (k !== NO_EVENT) {
        const spelling = (v.events ?? []).find((e) => eventKey(e) === k)!.trim();
        g.spellings.set(spelling, (g.spellings.get(spelling) ?? 0) + 1);
      }
      groups.set(k, g);
    }
  }
  return [...groups.entries()]
    .map(([key, g]) => ({
      key,
      count: g.count,
      label:
        key === NO_EVENT
          ? NO_EVENT_LABEL
          : known.get(key) ?? [...g.spellings.entries()].sort((a, b) => b[1] - a[1])[0][0],
    }))
    .sort((a, b) => (a.key === NO_EVENT ? 1 : b.key === NO_EVENT ? -1 : b.count - a.count));
}

/** The event-group keys a vendor belongs to (NO_EVENT when none). */
export function vendorEventKeys(v: DanVendor): string[] {
  const keys = [...new Set((v.events ?? []).map(eventKey).filter(Boolean))];
  return keys.length ? keys : [NO_EVENT];
}

/* ── Weeks (Monday–Sunday, Lagos time: UTC+1, no daylight saving) ── */

const LAGOS_OFFSET_MS = 60 * 60 * 1000;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export type VendorDateBasis = "registered" | "approved";

/** When the vendor registered (or last re-applied) / was approved; null if not approved. */
export function vendorDateMs(v: DanVendor, basis: VendorDateBasis): number | null {
  const sec = (t?: { seconds: number } | null) => (t?.seconds ? t.seconds * 1000 : null);
  if (basis === "registered") return sec(v.submittedAt);
  if (v.status !== "approved") return null;
  // Vendors added directly as approved have no review time — use when they were added
  return sec(v.reviewedAt) ?? sec(v.submittedAt);
}

/** Start (ms) of the Monday-to-Sunday week, Lagos time, containing `ms`. */
export function lagosWeekStart(ms: number): number {
  const d = new Date(ms + LAGOS_OFFSET_MS);
  const sinceMonday = (d.getUTCDay() + 6) % 7;
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - sinceMonday) - LAGOS_OFFSET_MS;
}

function weekRangeLabel(start: number): string {
  const fmt = (ms: number, withMonth: boolean) =>
    new Date(ms).toLocaleDateString("en-GB", { timeZone: "Africa/Lagos", day: "numeric", ...(withMonth ? { month: "short" } : {}) });
  const end = start + WEEK_MS - 1;
  const sameMonth = new Date(start + LAGOS_OFFSET_MS).getUTCMonth() === new Date(end + LAGOS_OFFSET_MS).getUTCMonth();
  return `${fmt(start, !sameMonth)} – ${fmt(end, true)}`;
}

/**
 * Week choices with how many vendors registered / were approved in each:
 * this week and last week always, older weeks (up to `maxWeeks` back) when
 * they have any.
 */
export function vendorWeekOptions(
  vendors: DanVendor[],
  basis: VendorDateBasis,
  now: number,
  maxWeeks = 12,
): { start: number; label: string; range: string; count: number }[] {
  const thisWeek = lagosWeekStart(now);
  const counts = new Map<number, number>();
  for (const v of vendors) {
    const t = vendorDateMs(v, basis);
    if (t !== null) counts.set(lagosWeekStart(t), (counts.get(lagosWeekStart(t)) ?? 0) + 1);
  }
  const out = [];
  for (let i = 0; i < maxWeeks; i++) {
    const start = thisWeek - i * WEEK_MS;
    const count = counts.get(start) ?? 0;
    if (i > 1 && count === 0) continue;
    const range = weekRangeLabel(start);
    out.push({ start, range, count, label: i === 0 ? "This week" : i === 1 ? "Last week" : range });
  }
  return out;
}

export type VendorExportFilters = {
  /** Empty = every status */
  statuses: DanVendor["status"][];
  /** Empty = every category; otherwise a vendor matches if it has any of them */
  categories: string[];
  /** Empty = every event; event-group keys (NO_EVENT for vendors with none) */
  events: string[];
  /** What the weeks refer to (also the sort order: newest first) */
  dateBasis?: VendorDateBasis;
  /** Empty = any time; otherwise lagosWeekStart() values */
  weeks?: number[];
};

export function filterVendorsForExport(vendors: DanVendor[], f: VendorExportFilters): DanVendor[] {
  const basis = f.dateBasis ?? "registered";
  const matched = vendors.filter((v) => {
    if (f.statuses.length && !f.statuses.includes(v.status)) return false;
    if (f.categories.length && !getVendorCategories(v).some((c) => f.categories.includes(c))) return false;
    if (f.events.length && !vendorEventKeys(v).some((k) => f.events.includes(k))) return false;
    if (f.weeks?.length) {
      const t = vendorDateMs(v, basis);
      if (t === null || !f.weeks.includes(lagosWeekStart(t))) return false;
    }
    return true;
  });
  // Newest first by the chosen date (vendors without one go last), then newest registration
  return matched.sort(
    (a, b) =>
      (vendorDateMs(b, basis) ?? -1) - (vendorDateMs(a, basis) ?? -1) ||
      (vendorDateMs(b, "registered") ?? -1) - (vendorDateMs(a, "registered") ?? -1),
  );
}

/** All categories in use, most common first. */
export function vendorCategoryOptions(vendors: DanVendor[]): { name: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const v of vendors) for (const c of getVendorCategories(v)) counts.set(c, (counts.get(c) ?? 0) + 1);
  return [...counts.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
}

function cell(v: DanVendor, col: VendorExportColumn, eventLabel: (key: string) => string): string {
  switch (col) {
    case "brand": return v.brandName ?? "";
    case "owner": return v.ownerName ?? "";
    case "email": return v.email ?? "";
    case "phone": return v.phone ?? "";
    case "instagram": return v.instagram ?? "";
    case "categories": return getVendorCategories(v).join(", ");
    case "events": {
      const keys = vendorEventKeys(v).filter((k) => k !== NO_EVENT);
      return keys.map(eventLabel).join(", ");
    }
    case "status": return v.status ? v.status[0].toUpperCase() + v.status.slice(1) : "";
    case "package": return v.status === "approved" ? PACKAGE_LABELS[v.package ?? "standard"] : "";
    case "onSite": return v.status === "approved" && v.published ? "Live" : "Hidden";
    case "registered":
      return v.submittedAt
        ? new Date(v.submittedAt.seconds * 1000).toLocaleDateString("en-NG", { timeZone: "Africa/Lagos", day: "numeric", month: "short", year: "numeric" })
        : "";
    case "approved": {
      const t = vendorDateMs(v, "approved");
      return t ? new Date(t).toLocaleDateString("en-NG", { timeZone: "Africa/Lagos", day: "numeric", month: "short", year: "numeric" }) : "";
    }
    case "description": return (v.description ?? "").replace(/\s+/g, " ").trim();
  }
}

export type VendorExportSheet = {
  name: string;
  header: string[];
  rows: string[][];
};

/** Excel sheet names: ≤31 chars, none of : \ / ? * [ ], and unique. */
function sheetName(raw: string, used: Set<string>): string {
  const base = (raw.replace(/[:\\/?*[\]]/g, " ").replace(/\s+/g, " ").trim() || "Vendors").slice(0, 31);
  let name = base;
  for (let i = 2; used.has(name.toLowerCase()); i++) {
    const suffix = ` (${i})`;
    name = base.slice(0, 31 - suffix.length) + suffix;
  }
  used.add(name.toLowerCase());
  return name;
}

/**
 * The sheets to write. With splitByEvent, one sheet per event group (a vendor
 * in two events appears on both), limited to the chosen events if any.
 */
export function buildVendorExport(
  vendors: DanVendor[],
  opts: {
    columns: VendorExportColumn[];
    splitByEvent: boolean;
    eventGroups: { key: string; label: string }[];
    /** Chosen event keys (empty = all) — limits which sheets a split creates */
    events?: string[];
  },
): VendorExportSheet[] {
  const cols = VENDOR_EXPORT_COLUMNS.filter((c) => opts.columns.includes(c.key));
  const labels = new Map(opts.eventGroups.map((g) => [g.key, g.label]));
  const eventLabel = (k: string) => labels.get(k) ?? k;
  const toRow = (v: DanVendor) => cols.map((c) => cell(v, c.key, eventLabel));
  const header = cols.map((c) => c.label);
  const used = new Set<string>();

  if (!opts.splitByEvent) {
    return [{ name: sheetName("Vendors", used), header, rows: vendors.map(toRow) }];
  }
  return opts.eventGroups
    .filter((g) => !opts.events?.length || opts.events.includes(g.key))
    .map((g) => ({
      name: sheetName(g.label, used),
      header,
      rows: vendors.filter((v) => vendorEventKeys(v).includes(g.key)).map(toRow),
    }))
    .filter((s) => s.rows.length > 0);
}

/** Column widths (in characters) that fit the longest value, within limits. */
export function columnWidths(sheet: VendorExportSheet, max = 60): number[] {
  return sheet.header.map((h, i) =>
    Math.min(max, Math.max(h.length, ...sheet.rows.map((r) => (r[i] ?? "").length)) + 2),
  );
}
