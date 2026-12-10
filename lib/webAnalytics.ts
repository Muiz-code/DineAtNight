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
  // Vercel gives daily points for at most 62 days ("invalid_group_by"), so weekly here
  { key: "90d", label: "90 days", ms: 90 * DAY, bucket: "week" },
] as const;
export type AnalyticsRange = (typeof ANALYTICS_RANGES)[number]["key"];
export type AnalyticsBucket = "hour" | "day" | "week";
const BUCKET_MS: Record<AnalyticsBucket, number> = { hour: HOUR, day: DAY, week: 7 * DAY };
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
  /** Breakdown lists; null = that list couldn't be read (the rest of the page still shows) */
  lists: Record<ListKind, TopRow[] | null>;
  /** UTM needs Vercel's Web Analytics Plus add-on; true = Vercel said so (402) */
  utmLocked: boolean;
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

/**
 * Totals for the period. Read from visits/aggregate by environment (one
 * "production" row), not visits/count: count rounds the end down to midnight, so
 * it left out today, while this covers the exact hours like the lists do.
 */
export function parseTotals(json: unknown): Totals {
  return rowsOf(json).reduce<Totals>((t, r) => ({ pageviews: t.pageviews + num(r.pageviews), visitors: t.visitors + num(r.visitors) }), { pageviews: 0, visitors: 0 });
}

/** Start of the bucket `ms` falls in; buckets start at `offset` past a multiple of their size. */
export function bucketStart(ms: number, bucket: AnalyticsBucket, offset = 0): number {
  const size = BUCKET_MS[bucket];
  return Math.floor((ms - offset) / size) * size + offset;
}

/**
 * visits/aggregate by hour/day/week → one point per bucket from `since` to
 * `until`, with 0 where Vercel sent no row (it leaves out empty ones). Buckets
 * line up with Vercel's own (its weeks don't start on a fixed day we know).
 */
export function parseSeries(json: unknown, since: number, until: number, bucket: AnalyticsBucket): SeriesPoint[] {
  const size = BUCKET_MS[bucket];
  const rows = rowsOf(json)
    .map((r) => ({ t: Date.parse(String(r.timestamp ?? "")), pageviews: num(r.pageviews), visitors: num(r.visitors) }))
    .filter((r) => Number.isFinite(r.t));
  const offset = rows.length ? ((rows[0].t % size) + size) % size : 0;
  const got = new Map<number, Totals>();
  for (const r of rows) {
    const k = bucketStart(r.t, bucket, offset);
    const prev = got.get(k) ?? { pageviews: 0, visitors: 0 };
    got.set(k, { pageviews: prev.pageviews + r.pageviews, visitors: prev.visitors + r.visitors });
  }
  const out: SeriesPoint[] = [];
  for (let t = bucketStart(since, bucket, offset); t <= until; t += size) {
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
  yousend_popup_shown: "Saw the Yousend pop-up (old)",
  shop_add_to_cart: "Added to cart (shop)",
  shop_checkout_started: "Started shop checkout",
};
export function eventLabel(name: string): string {
  if (EVENT_LABELS[name]) return EVENT_LABELS[name];
  const s = name.replace(/[_-]+/g, " ").trim();
  return s ? s[0].toUpperCase() + s.slice(1) : name;
}

/** The breakdown lists on the page, and the Vercel dimension each reads. */
export const LIST_DIMENSIONS = {
  pages: { by: "requestPath", limit: 10 },
  routes: { by: "route", limit: 10 },
  referrers: { by: "referrerHostname", limit: 10 },
  utm: { by: "utmSource", limit: 10 }, // needs Vercel's Web Analytics Plus add-on (402 without)
  countries: { by: "country", limit: 10 },
  devices: { by: "deviceType", limit: 5 },
  browsers: { by: "browserName", limit: 10 },
  os: { by: "osName", limit: 10 },
} as const;
export type ListKind = keyof typeof LIST_DIMENSIONS;

/** What "View all" can open: any list, or the events. */
export type FullListKind = ListKind | "events";
export function parseFullListKind(v: unknown): FullListKind | null {
  return v === "events" || (typeof v === "string" && Object.hasOwn(LIST_DIMENSIONS, v)) ? (v as FullListKind) : null;
}
export interface FullList {
  kind: FullListKind;
  /** The list's rows (null for events, or UTM when locked) */
  rows: TopRow[] | null;
  /** Only for kind "events" */
  events: EventRow[] | null;
  /** UTM without Vercel's Web Analytics Plus add-on */
  locked: boolean;
}

/** Share of all visitors, like Vercel: "95%", "<0.5%". */
export function sharePct(visitors: number, total: number): string {
  if (total <= 0) return "—";
  const p = (visitors / total) * 100;
  if (p > 0 && p < 0.5) return "<0.5%";
  return `${Math.round(p)}%`;
}

const DEVICE_LABELS: Record<string, string> = { mobile: "Mobile", desktop: "Desktop", tablet: "Tablet" };
let regionNames: Intl.DisplayNames | null | undefined;

/** What a list row says: "Direct" for no referrer, country names for codes… */
export function topLabel(kind: ListKind, row: TopRow): string {
  if (row.others) return "Others";
  const v = row.value;
  if (kind === "referrers") return v ?? "Direct (no referrer)";
  if (kind === "utm") return v ?? "(no utm_source)";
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

/** Brand mark shown next to a referrer, or null for a plain globe. */
export type ReferrerBrand = "instagram" | "facebook" | "google" | "paystack" | "threads" | "tiktok" | "x" | "youtube" | "linkedin" | "whatsapp";
export function referrerBrand(host: string | null): ReferrerBrand | null {
  if (!host) return null;
  const h = host.toLowerCase();
  const is = (d: string) => h === d || h.endsWith(`.${d}`);
  if (is("instagram.com")) return "instagram";
  if (is("facebook.com") || is("fb.com") || is("messenger.com")) return "facebook";
  if (/(^|\.)google\.[a-z.]+$/.test(h) || h.startsWith("com.google.")) return "google";
  if (is("paystack.com") || is("paystack.co")) return "paystack";
  if (is("threads.com") || is("threads.net")) return "threads";
  if (is("tiktok.com")) return "tiktok";
  if (is("x.com") || is("twitter.com") || h === "t.co") return "x";
  if (is("youtube.com") || h === "youtu.be") return "youtube";
  if (is("linkedin.com") || h === "lnkd.in") return "linkedin";
  if (is("whatsapp.com") || h === "wa.me") return "whatsapp";
  return null;
}
