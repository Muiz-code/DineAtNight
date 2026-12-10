/**
 * Admin → Analytics: the site's visitors and page views, read from Vercel Web
 * Analytics (the same numbers as the Vercel dashboard). Pure rules here, safe on
 * client and server; the Vercel calls are in lib/webAnalyticsServer.ts.
 *
 * Vercel's API gives visitors, page views and custom-event counts. It has no
 * bounce rate and no "online now", so the page doesn't show them.
 */

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

export const ANALYTICS_RANGES = [
  { key: "24h", label: "24 hours", ms: DAY, bucket: "hour" },
  { key: "7d", label: "7 days", ms: 7 * DAY, bucket: "day" },
  { key: "30d", label: "30 days", ms: 30 * DAY, bucket: "day" },
  { key: "90d", label: "90 days", ms: 90 * DAY, bucket: "day" },
] as const;
export type AnalyticsRange = (typeof ANALYTICS_RANGES)[number]["key"];
export type AnalyticsBucket = "hour" | "day";
export const DEFAULT_RANGE: AnalyticsRange = "7d";

export function parseRange(v: unknown): AnalyticsRange {
  return ANALYTICS_RANGES.find((r) => r.key === v)?.key ?? DEFAULT_RANGE;
}

/** The chosen period, and the same length just before it (for "+12%"). */
export function rangeWindow(range: AnalyticsRange, now: number) {
  const r = ANALYTICS_RANGES.find((x) => x.key === range) ?? ANALYTICS_RANGES[1];
  return { since: now - r.ms, until: now, prevSince: now - 2 * r.ms, prevUntil: now - r.ms, bucket: r.bucket as AnalyticsBucket };
}

export interface Totals {
  pageviews: number;
  visitors: number;
}
export interface SeriesPoint extends Totals {
  /** Start of the hour or day, ms (UTC) */
  t: number;
}
export interface TopRow extends Totals {
  /** The page, site, country code or device; null = none (e.g. typed the address) */
  value: string | null;
  /** Vercel's "Others" row: everything past the top 10 */
  others: boolean;
}
export interface EventRow {
  name: string;
  count: number;
  visitors: number;
}
export interface AnalyticsReport {
  range: AnalyticsRange;
  since: number;
  until: number;
  bucket: AnalyticsBucket;
  totals: Totals;
  /** The period before; null if it couldn't be read */
  previous: Totals | null;
  series: SeriesPoint[];
  /** null = that list couldn't be read (the rest of the page still shows) */
  pages: TopRow[] | null;
  referrers: TopRow[] | null;
  countries: TopRow[] | null;
  devices: TopRow[] | null;
  events: EventRow[] | null;
  fetchedAt: number;
}

// ── Reading Vercel's answers ──────────────────────────────────────────────────
// Parsed loosely: the docs show the fields by example only, so a missing field
// reads as 0 / empty instead of breaking the page.

const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const rowsOf = (json: unknown): Record<string, unknown>[] => {
  const data = (json as { data?: unknown } | null)?.data;
  return Array.isArray(data) ? data.filter((r): r is Record<string, unknown> => !!r && typeof r === "object") : [];
};

/** visits/count → { pageviews, visitors } */
export function parseTotals(json: unknown): Totals {
  const d = (json as { data?: Record<string, unknown> } | null)?.data ?? {};
  return { pageviews: num(d.pageviews), visitors: num(d.visitors) };
}

/** Start of the UTC hour or day that `ms` falls in. */
export function bucketStart(ms: number, bucket: AnalyticsBucket): number {
  const size = bucket === "hour" ? HOUR : DAY;
  return Math.floor(ms / size) * size;
}

/**
 * visits/aggregate by hour/day → one point per hour/day from `since` to `until`,
 * with 0 where Vercel sent no row (it leaves out empty hours/days).
 */
export function parseSeries(json: unknown, since: number, until: number, bucket: AnalyticsBucket): SeriesPoint[] {
  const size = bucket === "hour" ? HOUR : DAY;
  const got = new Map<number, Totals>();
  for (const r of rowsOf(json)) {
    const t = Date.parse(String(r.timestamp ?? ""));
    if (!Number.isFinite(t)) continue;
    const k = bucketStart(t, bucket);
    const prev = got.get(k) ?? { pageviews: 0, visitors: 0 };
    got.set(k, { pageviews: prev.pageviews + num(r.pageviews), visitors: prev.visitors + num(r.visitors) });
  }
  const out: SeriesPoint[] = [];
  for (let t = bucketStart(since, bucket); t <= until; t += size) {
    out.push({ t, ...(got.get(t) ?? { pageviews: 0, visitors: 0 }) });
  }
  return out;
}

const isOthers = (r: Record<string, unknown>, value: unknown) =>
  r.others === true || r.isOthers === true || (typeof value === "string" && value.toLowerCase() === "others");

/** visits/aggregate by one dimension → rows, most visitors first, "Others" last. */
export function parseTop(json: unknown, dimension: string): TopRow[] {
  const rows = rowsOf(json).map((r): TopRow => {
    const v = r[dimension];
    const others = isOthers(r, v);
    return {
      value: others || v == null || v === "" ? null : String(v),
      others,
      pageviews: num(r.pageviews),
      visitors: num(r.visitors),
    };
  });
  return rows
    .filter((r) => r.visitors > 0 || r.pageviews > 0)
    .sort((a, b) => Number(a.others) - Number(b.others) || b.visitors - a.visitors || b.pageviews - a.pageviews);
}

/** events/aggregate by eventName → rows, most used first. */
export function parseEvents(json: unknown): EventRow[] {
  return rowsOf(json)
    .map((r) => ({ name: typeof r.eventName === "string" ? r.eventName : "", count: num(r.count), visitors: num(r.visitors) }))
    .filter((r) => r.name && !isOthers({}, r.name) && r.count > 0)
    .sort((a, b) => b.count - a.count);
}

// ── Showing it ────────────────────────────────────────────────────────────────

/** Whole-number % change; null when there's nothing to compare with. */
export function pctChange(current: number, previous: number | null | undefined): number | null {
  if (previous == null || previous <= 0) return null;
  return Math.round(((current - previous) / previous) * 100);
}

/** Custom events sent with track() in the site code, in plain words. */
export const EVENT_LABELS: Record<string, string> = {
  buy_tickets_click: "Clicked Buy tickets",
  ticket_purchase: "Bought tickets",
  ticket_claim_free: "Claimed free tickets",
  newsletter_signup: "Joined the newsletter",
  yousend_click: "Clicked Get Yousend",
  shop_add_to_cart: "Added to cart (shop)",
  shop_checkout_started: "Started shop checkout",
};
export function eventLabel(name: string): string {
  if (EVENT_LABELS[name]) return EVENT_LABELS[name];
  const s = name.replace(/[_-]+/g, " ").trim();
  return s ? s[0].toUpperCase() + s.slice(1) : name;
}

const DEVICE_LABELS: Record<string, string> = { mobile: "Phone", desktop: "Computer", tablet: "Tablet" };
let regionNames: Intl.DisplayNames | null | undefined;

/** What a list row says: "Direct" for no referrer, country names for codes… */
export function topLabel(kind: "pages" | "referrers" | "countries" | "devices", row: TopRow): string {
  if (row.others) return "Others";
  const v = row.value;
  if (kind === "referrers") return v ?? "Direct (no referrer)";
  if (v == null) return "Unknown";
  if (kind === "devices") return DEVICE_LABELS[v.toLowerCase()] ?? v[0].toUpperCase() + v.slice(1);
  if (kind === "countries" && /^[A-Z]{2}$/i.test(v)) {
    if (regionNames === undefined) {
      try {
        regionNames = new Intl.DisplayNames(["en"], { type: "region" });
      } catch {
        regionNames = null;
      }
    }
    return regionNames?.of(v.toUpperCase()) ?? v;
  }
  return v;
}

/** 🇳🇬 for "NG"; "" for anything else. */
export function flagOf(code: string | null): string {
  if (!code || !/^[A-Z]{2}$/i.test(code)) return "";
  return String.fromCodePoint(...[...code.toUpperCase()].map((c) => 0x1f1a5 + c.charCodeAt(0)));
}
