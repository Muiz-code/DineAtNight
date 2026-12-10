/**
 * Server side of Admin → Analytics: reads Vercel Web Analytics with the REST API
 * (https://vercel.com/docs/analytics/web-analytics-api). Server-only: it uses
 * the WEB_ANALYTICS_TOKEN access token.
 *
 * Env:
 *   WEB_ANALYTICS_TOKEN    Vercel access token (Account Settings → Tokens). Required.
 *   WEB_ANALYTICS_PROJECT  Vercel project name or id. Default "dine-at-night".
 *   WEB_ANALYTICS_TEAM     Team id ("team_…") or slug (e.g. "muizs-projects-f348161a",
 *                          as in the deployment URLs). Needed with a token scoped to
 *                          one project, which isn't allowed to list teams; with a
 *                          wider token the team is found when unset.
 *
 * Reports are kept in memory for 5 minutes per range, so opening the page again
 * doesn't call Vercel again.
 */
import {
  LIST_DIMENSIONS,
  parseEvents,
  parseSeries,
  parseTop,
  parseTotals,
  rangeWindow,
  type AnalyticsRange,
  type AnalyticsReport,
  type FullList,
  type FullListKind,
  type ListKind,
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
    /** "team": finding the team failed (a token scoped to one project can't list teams) */
    readonly step?: "team",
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
    const json = (await vercelGet(`${API}/v2/teams?limit=100`).catch((err) => {
      throw new AnalyticsError(`Team lookup failed (set WEB_ANALYTICS_TEAM): ${err instanceof Error ? err.message : err}`, err instanceof AnalyticsError ? err.status : 0, "team");
    })) as { teams?: { id?: string }[] };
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
  // Totals by environment (production only by default), to the hour: see parseTotals
  const totalsFor = (since: number, until: number) => query("visits/aggregate", { since, until, by: "environment", limit: 5 }).then(parseTotals);
  let utmLocked = false;
  const list = async (kind: ListKind) => {
    const { by, limit } = LIST_DIMENSIONS[kind];
    try {
      return parseTop(await query("visits/aggregate", { ...span, by, limit }), by);
    } catch (err) {
      // UTM without the Web Analytics Plus add-on: expected, not an error
      if (kind === "utm" && err instanceof AnalyticsError && err.status === 402) {
        utmLocked = true;
        return null;
      }
      console.error(`[analytics] ${kind} not loaded:`, err);
      return null;
    }
  };
  const kinds = Object.keys(LIST_DIMENSIONS) as ListKind[];

  const [totals, previous, series, events, listRows] = await Promise.all([
    totalsFor(w.since, w.until),
    optional("previous period", totalsFor(w.prevSince, w.prevUntil)),
    query("visits/aggregate", { ...span, by: w.bucket, limit: 100 }).then((j) => parseSeries(j, w.since, w.until, w.bucket)),
    optional("events", query("events/aggregate", { ...span, by: "eventName", limit: 20 }).then(parseEvents)),
    Promise.all(kinds.map(list)),
  ]);
  const lists = Object.fromEntries(kinds.map((k, i) => [k, listRows[i]])) as AnalyticsReport["lists"];
  return { range, since: w.since, until: w.until, bucket: w.bucket, totals, previous, series, lists, utmLocked, events, fetchedAt: now };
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

export const FULL_LIST_LIMIT = 100; // Vercel's maximum
const fullCache = new Map<string, { at: number; list: FullList }>();

/**
 * "View all" for one list (up to 100 rows), over the same hours as the report on
 * screen so the numbers match. Kept 5 minutes like the report.
 */
export async function getFullList(range: AnalyticsRange, kind: FullListKind, now = Date.now()): Promise<FullList> {
  const shown = cache.get(range);
  const w = shown && now - shown.fetchedAt < REPORT_TTL_MS ? { since: shown.since, until: shown.until } : rangeWindow(range, now);
  const key = `${range}:${kind}:${w.since}`;
  const hit = fullCache.get(key);
  if (hit && now - hit.at < REPORT_TTL_MS) return hit.list;

  const span = { since: w.since, until: w.until };
  let list: FullList;
  if (kind === "events") {
    list = { kind, events: parseEvents(await query("events/aggregate", { ...span, by: "eventName", limit: FULL_LIST_LIMIT })), rows: null, locked: false };
  } else {
    const { by } = LIST_DIMENSIONS[kind];
    try {
      list = { kind, rows: parseTop(await query("visits/aggregate", { ...span, by, limit: FULL_LIST_LIMIT }), by), events: null, locked: false };
    } catch (err) {
      if (kind === "utm" && err instanceof AnalyticsError && err.status === 402) list = { kind, rows: null, events: null, locked: true };
      else throw err;
    }
  }
  fullCache.set(key, { at: now, list });
  return list;
}

/** Tests only. */
export function clearAnalyticsCache() {
  cache.clear();
  fullCache.clear();
  teamParam = null;
}
