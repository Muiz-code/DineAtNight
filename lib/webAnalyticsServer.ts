/**
 * Server side of Admin → Analytics: reads Vercel Web Analytics with the REST API
 * (https://vercel.com/docs/analytics/web-analytics-api). Server-only: it uses
 * the WEB_ANALYTICS_TOKEN access token.
 *
 * Env:
 *   WEB_ANALYTICS_TOKEN    Vercel access token (Account Settings → Tokens). Required.
 *   WEB_ANALYTICS_PROJECT  Vercel project name or id. Default "dine-at-night".
 *   WEB_ANALYTICS_TEAM     Team id ("team_…") or slug. Optional: when unset, the
 *                          team that owns the project is found with the token.
 *
 * Reports are kept in memory for 5 minutes per range, so opening the page again
 * doesn't call Vercel again.
 */
import {
  parseEvents,
  parseSeries,
  parseTop,
  parseTotals,
  rangeWindow,
  type AnalyticsRange,
  type AnalyticsReport,
} from "./webAnalytics";

const API = "https://api.vercel.com";
const QUERY = `${API}/v1/query/web-analytics`;
export const REPORT_TTL_MS = 5 * 60 * 1000;
/** "Refresh" only calls Vercel again once the copy is this old. */
export const REFRESH_MIN_MS = 60 * 1000;

export class AnalyticsError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export function analyticsConfigured(): boolean {
  return !!process.env.WEB_ANALYTICS_TOKEN?.trim();
}

const project = () => process.env.WEB_ANALYTICS_PROJECT?.trim() || "dine-at-night";

async function vercelGet(url: string): Promise<unknown> {
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${process.env.WEB_ANALYTICS_TOKEN?.trim()}` },
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const body = (await res.text().catch(() => "")).slice(0, 300);
    throw new AnalyticsError(`Vercel ${res.status} for ${url.replace(API, "").split("?")[0]}: ${body}`, res.status);
  }
  return res.json();
}

/** "teamId=…" / "slug=…" / "" (project on a personal account). */
let teamParam: Promise<string> | null = null;
function team(): Promise<string> {
  const set = process.env.WEB_ANALYTICS_TEAM?.trim();
  if (set) return Promise.resolve(set.startsWith("team_") ? `teamId=${encodeURIComponent(set)}` : `slug=${encodeURIComponent(set)}`);
  teamParam ??= (async () => {
    const json = (await vercelGet(`${API}/v2/teams?limit=100`)) as { teams?: { id?: string }[] };
    for (const t of json.teams ?? []) {
      if (!t.id) continue;
      try {
        await vercelGet(`${API}/v9/projects/${encodeURIComponent(project())}?teamId=${encodeURIComponent(t.id)}`);
        return `teamId=${encodeURIComponent(t.id)}`;
      } catch {
        // not this team
      }
    }
    return "";
  })().catch((err) => {
    teamParam = null; // try again next time
    throw err;
  });
  return teamParam;
}

async function query(path: string, params: Record<string, string | number>): Promise<unknown> {
  const qs = new URLSearchParams({ projectId: project() });
  for (const [k, v] of Object.entries(params)) qs.set(k, String(v));
  const t = await team();
  return vercelGet(`${QUERY}/${path}?${qs}${t ? `&${t}` : ""}`);
}

/** A list that failed is left out (null) instead of failing the whole page. */
async function optional<T>(what: string, p: Promise<T>): Promise<T | null> {
  try {
    return await p;
  } catch (err) {
    console.error(`[analytics] ${what} not loaded:`, err);
    return null;
  }
}

export async function buildReport(range: AnalyticsRange, now = Date.now()): Promise<AnalyticsReport> {
  const w = rangeWindow(range, now);
  const span = { since: w.since, until: w.until };
  const top = (by: string, limit: number) => query("visits/aggregate", { ...span, by, limit }).then((j) => parseTop(j, by));

  const [totals, previous, series, pages, referrers, countries, devices, events] = await Promise.all([
    query("visits/count", span).then(parseTotals),
    optional("previous period", query("visits/count", { since: w.prevSince, until: w.prevUntil }).then(parseTotals)),
    query("visits/aggregate", { ...span, by: w.bucket, limit: 100 }).then((j) => parseSeries(j, w.since, w.until, w.bucket)),
    optional("pages", top("requestPath", 10)),
    optional("referrers", top("referrerHostname", 10)),
    optional("countries", top("country", 10)),
    optional("devices", top("deviceType", 5)),
    optional("events", query("events/aggregate", { ...span, by: "eventName", limit: 20 }).then(parseEvents)),
  ]);
  return { range, since: w.since, until: w.until, bucket: w.bucket, totals, previous, series, pages, referrers, countries, devices, events, fetchedAt: now };
}

const cache = new Map<AnalyticsRange, AnalyticsReport>();

/** The report for a range, from the 5-minute copy when there is one. */
export async function getReport(range: AnalyticsRange, opts: { refresh?: boolean } = {}, now = Date.now()): Promise<AnalyticsReport> {
  const hit = cache.get(range);
  if (hit) {
    const age = now - hit.fetchedAt;
    if (age < REPORT_TTL_MS && !(opts.refresh && age >= REFRESH_MIN_MS)) return hit;
  }
  const report = await buildReport(range, now);
  cache.set(range, report);
  return report;
}

/** Tests only. */
export function clearAnalyticsCache() {
  cache.clear();
  teamParam = null;
}
