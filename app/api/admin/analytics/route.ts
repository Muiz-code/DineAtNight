import { NextRequest, NextResponse } from "next/server";
import { getAdminEmail } from "@/lib/session";
import { parseRange } from "@/lib/webAnalytics";
import { AnalyticsError, analyticsConfigured, getReport } from "@/lib/webAnalyticsServer";

/**
 * GET /api/admin/analytics?range=7d[&refresh=1] — visitors, page views, top
 * pages/referrers/countries/devices and custom events from Vercel Web Analytics.
 * Admin-only. See lib/webAnalyticsServer.ts.
 */
export async function GET(req: NextRequest) {
  if (!(await getAdminEmail(req))) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  if (!analyticsConfigured()) {
    return NextResponse.json({ notConfigured: true, error: "Analytics isn't connected to Vercel yet." }, { status: 503 });
  }
  const range = parseRange(req.nextUrl.searchParams.get("range"));
  try {
    const report = await getReport(range, { refresh: req.nextUrl.searchParams.get("refresh") === "1" });
    return NextResponse.json({ report }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[admin/analytics]", err);
    const status = err instanceof AnalyticsError ? err.status : 0;
    const error =
      err instanceof AnalyticsError && err.step === "team"
        ? "Analytics needs the Vercel team name. Add WEB_ANALYTICS_TEAM in Vercel's environment variables (the team part of a deployment address, e.g. muizs-projects-…), then redeploy."
        : status === 401 || status === 403
        ? "Vercel turned down the analytics key. It may have expired or been deleted. Make a new one and update WEB_ANALYTICS_TOKEN in Vercel."
        : status === 404
          ? "Vercel couldn't find the project. Check WEB_ANALYTICS_PROJECT (and WEB_ANALYTICS_TEAM) in Vercel."
          : "Couldn't load the analytics from Vercel. Please try again in a minute.";
    return NextResponse.json({ error }, { status: 502 });
  }
}
