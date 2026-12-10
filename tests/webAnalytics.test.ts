import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// Admin → Analytics: reading Vercel Web Analytics (lib/webAnalytics*.ts, /api/admin/analytics)
const session = vi.hoisted(() => ({ getAdminEmail: vi.fn() }));
vi.mock("@/lib/session", async (orig) => ({ ...(await orig<typeof import("@/lib/session")>()), ...session }));

const wa = await import("@/lib/webAnalytics");
const server = await import("@/lib/webAnalyticsServer");
const route = await import("@/app/api/admin/analytics/route");

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 11, 10, 9, 30); // 10 Dec 2026, 09:30 UTC

describe("ranges", () => {
  it("falls back to 7 days and gives the period before for comparison", () => {
    expect(wa.parseRange("30d")).toBe("30d");
    expect(wa.parseRange("1y")).toBe("7d");
    expect(wa.parseRange(null)).toBe("7d");
    expect(wa.rangeWindow("7d", NOW)).toEqual({ since: NOW - 7 * DAY, until: NOW, prevSince: NOW - 14 * DAY, prevUntil: NOW - 7 * DAY, bucket: "day" });
    expect(wa.rangeWindow("24h", NOW).bucket).toBe("hour");
    expect(wa.rangeWindow("90d", NOW).bucket).toBe("week"); // Vercel: daily points for 62 days at most
  });
});

describe("reading Vercel's answers", () => {
  it("totals from the by-environment rows, with missing fields as 0", () => {
    // Real answer shape (10 Dec 2026)
    expect(wa.parseTotals({ data: [{ environment: "production", visitors: 9960, pageviews: 12972 }] })).toEqual({ pageviews: 12972, visitors: 9960 });
    expect(wa.parseTotals({ data: [] })).toEqual({ pageviews: 0, visitors: 0 });
    expect(wa.parseTotals({})).toEqual({ pageviews: 0, visitors: 0 });
    expect(wa.parseTotals(null)).toEqual({ pageviews: 0, visitors: 0 });
  });

  it("weekly points line up with Vercel's weeks, whatever day they start on", () => {
    // Weeks starting on a Monday (8 Dec 2026 is a Monday)
    const pts = wa.parseSeries(
      { data: [{ timestamp: "2026-11-24T00:00:00Z", pageviews: 70, visitors: 50 }, { timestamp: "2026-12-08T00:00:00Z", pageviews: 30, visitors: 20 }] },
      NOW - 21 * DAY,
      NOW,
      "week",
    );
    expect(pts.map((p) => new Date(p.t).toISOString().slice(0, 10))).toEqual(["2026-11-17", "2026-11-24", "2026-12-01", "2026-12-08"]);
    expect(pts.map((p) => p.visitors)).toEqual([0, 50, 0, 20]);
  });

  it("a point per day from the start day to today, filling days Vercel left out", () => {
    const since = NOW - 3 * DAY;
    const pts = wa.parseSeries(
      {
        data: [
          { timestamp: "2026-12-07T00:00:00.000Z", pageviews: 20, visitors: 10 },
          { timestamp: "2026-12-09T00:00:00Z", pageviews: 5, visitors: 4 },
          { timestamp: "not a date", pageviews: 99, visitors: 99 },
        ],
      },
      since,
      NOW,
      "day",
    );
    expect(pts.map((p) => new Date(p.t).toISOString().slice(0, 10))).toEqual(["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"]);
    expect(pts.map((p) => p.visitors)).toEqual([10, 0, 4, 0]);
  });

  it("hourly points for the last 24 hours", () => {
    const pts = wa.parseSeries({ data: [{ timestamp: "2026-12-10T08:00:00Z", pageviews: 3, visitors: 2 }] }, NOW - DAY, NOW, "hour");
    expect(pts).toHaveLength(25); // 09:00 yesterday … 09:00 today
    expect(pts.at(-2)).toEqual({ t: Date.UTC(2026, 11, 10, 8), pageviews: 3, visitors: 2 });
  });

  it("top lists: most visitors first, Others last, empty referrer = no referrer", () => {
    const rows = wa.parseTop(
      {
        data: [
          { referrerHostname: "Others", pageviews: 900, visitors: 800 },
          { referrerHostname: "m.facebook.com", pageviews: 2500, visitors: 2300 },
          { referrerHostname: null, pageviews: 400, visitors: 300 },
          { referrerHostname: "instagram.com", pageviews: 6000, visitors: 5400 },
          { referrerHostname: "zero.example", pageviews: 0, visitors: 0 },
        ],
      },
      "referrerHostname",
    );
    expect(rows.map((r) => wa.topLabel("referrers", r))).toEqual(["instagram.com", "m.facebook.com", "Direct (no referrer)", "Others"]);
    expect(rows.at(-1)?.others).toBe(true);
  });

  it("custom events by name, most used first", () => {
    const rows = wa.parseEvents({
      data: [
        { eventName: "yousend_click", count: 13, visitors: 12 },
        { eventName: "buy_tickets_click", count: 400, visitors: 350 },
        { eventName: "", count: 5, visitors: 5 },
        { eventName: "Others", count: 3, visitors: 3 },
      ],
    });
    expect(rows.map((r) => r.name)).toEqual(["buy_tickets_click", "yousend_click"]);
  });
});

describe("showing it", () => {
  it("% change, or nothing when there's no earlier number", () => {
    expect(wa.pctChange(10073, 5139)).toBe(96);
    expect(wa.pctChange(50, 100)).toBe(-50);
    expect(wa.pctChange(5, 0)).toBeNull();
    expect(wa.pctChange(5, null)).toBeNull();
  });

  it("labels: events, countries, devices", () => {
    expect(wa.eventLabel("ticket_purchase")).toBe("Bought tickets");
    expect(wa.eventLabel("some_new_event")).toBe("Some new event");
    expect(wa.topLabel("countries", { value: "NG", others: false, pageviews: 1, visitors: 1 })).toBe("Nigeria");
    expect(wa.topLabel("devices", { value: "mobile", others: false, pageviews: 1, visitors: 1 })).toBe("Mobile");
    expect(wa.topLabel("utm", { value: null, others: false, pageviews: 1, visitors: 1 })).toBe("(no utm_source)");
  });

  it("% of all visitors, like Vercel", () => {
    expect(wa.sharePct(9500, 10000)).toBe("95%");
    expect(wa.sharePct(20, 10000)).toBe("<0.5%");
    expect(wa.sharePct(0, 10000)).toBe("0%");
    expect(wa.sharePct(5, 0)).toBe("—");
  });

  it("referrer logos for the big sites, a globe for the rest", () => {
    expect(wa.referrerBrand("instagram.com")).toBe("instagram");
    expect(wa.referrerBrand("l.instagram.com")).toBe("instagram");
    expect(wa.referrerBrand("m.facebook.com")).toBe("facebook");
    expect(wa.referrerBrand("google.com.ng")).toBe("google");
    expect(wa.referrerBrand("com.google.android.googlequicksearchbox")).toBe("google");
    expect(wa.referrerBrand("checkout.paystack.com")).toBe("paystack");
    expect(wa.referrerBrand("threads.com")).toBe("threads");
    expect(wa.referrerBrand("notinstagram.com")).toBeNull();
    expect(wa.referrerBrand(null)).toBeNull();
  });
});

// ── Server: calls to Vercel ────────────────────────────────────────────────────

type Call = { path: string; params: URLSearchParams; auth: string | null };
let calls: Call[] = [];
let fail: (path: string, params: URLSearchParams) => number | null = () => null;

/** The comparison period ends well before now (the route uses the real clock, the other tests NOW). */
const isPrevious = (params: URLSearchParams) => Number(params.get("until")) < Math.min(NOW, Date.now()) - HOUR;

function vercel(path: string, params: URLSearchParams): unknown {
  if (path === "/v2/teams") return { teams: [{ id: "team_other" }, { id: "team_dan" }] };
  if (path === "/v9/projects/dine-at-night") return params.get("teamId") === "team_dan" ? { id: "prj_1" } : null;
  if (path.endsWith("/visits/aggregate")) {
    const by = params.get("by");
    if (by === "environment") return isPrevious(params) ? { data: [{ environment: "production", pageviews: 7000, visitors: 5139 }] } : { data: [{ environment: "production", pageviews: 13128, visitors: 10073 }] };
    if (by === "day") return { data: [{ timestamp: "2026-12-09T00:00:00Z", pageviews: 2000, visitors: 1900 }] };
    if (by === "requestPath") return { data: [{ requestPath: "/event", pageviews: 11000, visitors: 9300 }] };
    return { data: [] };
  }
  if (path.endsWith("/events/aggregate")) return { data: [{ eventName: "yousend_click", count: 13, visitors: 12 }] };
  return null;
}

beforeEach(() => {
  vi.clearAllMocks();
  server.clearAnalyticsCache();
  calls = [];
  fail = () => null;
  vi.stubEnv("WEB_ANALYTICS_TOKEN", "tok_test");
  vi.stubEnv("WEB_ANALYTICS_TEAM", "");
  vi.stubEnv("WEB_ANALYTICS_PROJECT", "");
  session.getAdminEmail.mockResolvedValue("admin@dineatnight.com");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const call = { path: url.pathname, params: url.searchParams, auth: new Headers(init?.headers).get("Authorization") };
      calls.push(call);
      const status = fail(call.path, call.params);
      const body = status ? null : vercel(call.path, call.params);
      if (status || body === null) return new Response("{}", { status: status ?? 404 });
      return Response.json(body);
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("buildReport", () => {
  it("finds the team that owns the project, then asks for totals, the chart, lists and events", async () => {
    const r = await server.buildReport("7d", NOW);
    expect(r.totals).toEqual({ pageviews: 13128, visitors: 10073 });
    expect(r.previous).toEqual({ pageviews: 7000, visitors: 5139 });
    expect(r.series).toHaveLength(8);
    expect(r.series.find((p) => p.t === Date.UTC(2026, 11, 9))?.visitors).toBe(1900);
    expect(r.lists.pages).toEqual([{ value: "/event", others: false, pageviews: 11000, visitors: 9300 }]);
    expect(r.lists.routes).toEqual([]);
    expect(r.utmLocked).toBe(false);
    expect(r.events).toEqual([{ name: "yousend_click", count: 13, visitors: 12 }]);

    const queries = calls.filter((c) => c.path.startsWith("/v1/query/web-analytics/"));
    // totals ×2, chart, events, 8 lists
    expect(queries).toHaveLength(12);
    expect(new Set(queries.map((q) => q.params.get("by")))).toEqual(
      new Set(["environment", "day", "eventName", "requestPath", "route", "referrerHostname", "utmSource", "country", "deviceType", "browserName", "osName"]),
    );
    for (const q of queries) {
      expect(q.params.get("projectId")).toBe("dine-at-night");
      expect(q.params.get("teamId")).toBe("team_dan");
      expect(q.auth).toBe("Bearer tok_test");
    }
    // The team is looked up once
    await server.buildReport("30d", NOW);
    expect(calls.filter((c) => c.path === "/v2/teams")).toHaveLength(1);
  });

  it("uses WEB_ANALYTICS_TEAM / _PROJECT when set (slug or team id)", async () => {
    vi.stubEnv("WEB_ANALYTICS_TEAM", "muizs-projects");
    vi.stubEnv("WEB_ANALYTICS_PROJECT", "prj_abc");
    await server.buildReport("24h", NOW);
    const q = calls.find((c) => c.params.get("by") === "environment")!;
    expect(q.params.get("slug")).toBe("muizs-projects");
    expect(q.params.get("projectId")).toBe("prj_abc");
    expect(calls.some((c) => c.path === "/v2/teams")).toBe(false);
  });

  it("a list that fails is left out; the page still loads", async () => {
    fail = (path) => (path.endsWith("/events/aggregate") ? 402 : null);
    const r = await server.buildReport("7d", NOW);
    expect(r.events).toBeNull();
    expect(r.totals.visitors).toBe(10073);
  });

  it("UTM without Vercel's Web Analytics Plus add-on (402) is shown as locked, not logged as an error", async () => {
    fail = (_path, params) => (params.get("by") === "utmSource" ? 402 : null);
    const r = await server.buildReport("7d", NOW);
    expect(r.utmLocked).toBe(true);
    expect(r.lists.utm).toBeNull();
    expect(r.lists.pages).not.toBeNull();
    expect(console.error).not.toHaveBeenCalled();
  });

  it("the totals failing fails the report", async () => {
    fail = (_path, params) => (params.get("by") === "environment" && !isPrevious(params) ? 403 : null);
    await expect(server.buildReport("7d", NOW)).rejects.toMatchObject({ status: 403 });
  });
});

describe("getReport cache", () => {
  it("keeps a report for 5 minutes; Refresh calls again only after a minute", async () => {
    await server.getReport("7d", {}, NOW);
    const n = calls.length;
    await server.getReport("7d", {}, NOW + 2 * 60_000);
    expect(calls.length).toBe(n);
    await server.getReport("7d", { refresh: true }, NOW + 30_000);
    expect(calls.length).toBe(n);
    await server.getReport("7d", { refresh: true }, NOW + 61_000);
    expect(calls.length).toBeGreaterThan(n);
  });
});

describe("GET /api/admin/analytics", () => {
  const get = (q = "") => new NextRequest(`http://localhost/api/admin/analytics${q}`);

  it("is admin-only", async () => {
    session.getAdminEmail.mockResolvedValue(null);
    expect((await route.GET(get())).status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it("says when the token isn't set", async () => {
    vi.stubEnv("WEB_ANALYTICS_TOKEN", "");
    const res = await route.GET(get());
    expect(res.status).toBe(503);
    expect((await res.json()).notConfigured).toBe(true);
  });

  it("returns the report for the range", async () => {
    const res = await route.GET(get("?range=30d"));
    expect(res.status).toBe(200);
    const { report } = await res.json();
    expect(report.range).toBe("30d");
    expect(report.totals.visitors).toBe(10073);
  });

  it("a refused token gets a plain message", async () => {
    vi.stubEnv("WEB_ANALYTICS_TEAM", "muizs-projects");
    fail = () => 403;
    const res = await route.GET(get());
    expect(res.status).toBe(502);
    expect((await res.json()).error).toMatch(/turned down the analytics key/);
  });

  it("a token that can't list teams (scoped to the project) asks for WEB_ANALYTICS_TEAM", async () => {
    fail = (path) => (path === "/v2/teams" ? 403 : null);
    const res = await route.GET(get());
    expect(res.status).toBe(502);
    expect((await res.json()).error).toMatch(/WEB_ANALYTICS_TEAM/);
  });
});

describe("View all (one list in full)", () => {
  const get = (q: string) => new NextRequest(`http://localhost/api/admin/analytics${q}`);

  it("returns up to 100 rows of one list, over the same hours as the report on screen", async () => {
    vi.stubEnv("WEB_ANALYTICS_TEAM", "muizs-projects");
    await server.getReport("7d", {}, NOW);
    const list = await server.getFullList("7d", "pages", NOW + 60_000);
    expect(list.rows).toEqual([{ value: "/event", others: false, pageviews: 11000, visitors: 9300 }]);
    const q = calls.filter((c) => c.params.get("by") === "requestPath").at(-1)!;
    expect(q.params.get("limit")).toBe("100");
    expect(q.params.get("since")).toBe(String(NOW - 7 * DAY)); // the report's window, not a minute later
    // kept for 5 minutes
    const n = calls.length;
    await server.getFullList("7d", "pages", NOW + 2 * 60_000);
    expect(calls.length).toBe(n);
  });

  it("events in full, and UTM locked without the add-on", async () => {
    vi.stubEnv("WEB_ANALYTICS_TEAM", "muizs-projects");
    expect((await server.getFullList("7d", "events", NOW)).events).toEqual([{ name: "yousend_click", count: 13, visitors: 12 }]);
    fail = (_path, params) => (params.get("by") === "utmSource" ? 402 : null);
    expect(await server.getFullList("7d", "utm", NOW)).toMatchObject({ locked: true, rows: null });
  });

  it("the route takes &list=, refuses unknown lists, and is admin-only", async () => {
    vi.stubEnv("WEB_ANALYTICS_TEAM", "muizs-projects");
    const res = await route.GET(get("?range=7d&list=countries"));
    expect(res.status).toBe(200);
    expect((await res.json()).list.kind).toBe("countries");
    expect((await route.GET(get("?range=7d&list=passwords"))).status).toBe(400);
    session.getAdminEmail.mockResolvedValue(null);
    expect((await route.GET(get("?range=7d&list=countries"))).status).toBe(401);
  });
});
