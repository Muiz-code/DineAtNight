"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { ChartLine, ExternalLink, RefreshCw, TrendingDown, TrendingUp } from "lucide-react";
import { adminFetch } from "@/lib/adminSessionClient";
import {
  ANALYTICS_RANGES,
  DEFAULT_RANGE,
  eventLabel,
  flagOf,
  pctChange,
  topLabel,
  type AnalyticsBucket,
  type AnalyticsRange,
  type AnalyticsReport,
  type SeriesPoint,
  type TopRow,
} from "@/lib/webAnalytics";

type Metric = "visitors" | "pageviews";
const METRIC_LABEL: Record<Metric, string> = { visitors: "Visitors", pageviews: "Page views" };
const ACCENT = "#FFFF00";

const fmt = (n: number) => n.toLocaleString("en-NG");
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

/** Hours are labelled in Lagos time; days are Vercel's (UTC) days. */
const hourFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", hour: "2-digit", minute: "2-digit", hour12: false });
const dayFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short" });
const longDayFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
const longHourFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
const tickLabel = (t: number, b: AnalyticsBucket) => (b === "hour" ? hourFmt.format(t) : dayFmt.format(t));
const pointLabel = (t: number, b: AnalyticsBucket) => (b === "hour" ? `${longHourFmt.format(t)} (Lagos)` : longDayFmt.format(t));

function ago(ms: number): string {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  return `${Math.floor(m / 60)} h ago`;
}

export default function AnalyticsPage() {
  const [range, setRange] = useState<AnalyticsRange>(DEFAULT_RANGE);
  const [metric, setMetric] = useState<Metric>("visitors");
  const [report, setReport] = useState<AnalyticsReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notConfigured, setNotConfigured] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const latest = useRef(0);

  const load = useCallback(async (r: AnalyticsRange, refresh = false) => {
    const id = ++latest.current;
    setLoading(true);
    setError("");
    try {
      const res = await adminFetch(`/api/admin/analytics?range=${r}${refresh ? "&refresh=1" : ""}`, { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (id !== latest.current) return;
      if (data.notConfigured) {
        setNotConfigured(true);
        return;
      }
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setNotConfigured(false);
      setReport(data.report);
      setNow(Date.now());
    } catch (err) {
      if (id !== latest.current) return;
      console.error("[admin/analytics] load failed:", err);
      setError(err instanceof Error && !/^HTTP \d+$/.test(err.message) ? err.message : "Couldn't load the analytics. Please try again.");
    } finally {
      if (id === latest.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(range);
  }, [range, load]);

  // Keep "Updated 3 min ago" current
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  const rangeLabel = ANALYTICS_RANGES.find((r) => r.key === range)?.label ?? "";

  return (
    <div className="w-full space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-white uppercase tracking-widest">Analytics</h1>
          <p className="text-gray-600 text-sm mt-0.5">Who visits the live site, from Vercel Web Analytics</p>
        </div>
        {!notConfigured && (
          <div className="flex items-center gap-2 flex-wrap">
            <div className="flex gap-1 p-1 rounded-xl border border-white/8 bg-white/[0.02]" role="group" aria-label="Period">
              {ANALYTICS_RANGES.map((r) => {
                const on = r.key === range;
                return (
                  <button
                    key={r.key}
                    onClick={() => setRange(r.key)}
                    aria-pressed={on}
                    className="px-3 py-1.5 rounded-lg text-xs font-bold uppercase tracking-widest transition-all"
                    style={{ color: on ? ACCENT : "rgba(255,255,255,0.4)", background: on ? `${ACCENT}14` : "transparent" }}
                  >
                    {r.label}
                  </button>
                );
              })}
            </div>
            <button
              onClick={() => void load(range, true)}
              disabled={loading}
              title="Load the latest numbers from Vercel"
              className="flex items-center gap-2 px-3 py-2 rounded-lg border border-white/10 text-gray-300 text-xs font-bold uppercase tracking-widest hover:border-white/30 disabled:opacity-40"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              <span className="hidden sm:inline">Refresh</span>
            </button>
          </div>
        )}
      </div>

      {notConfigured ? (
        <SetupCard />
      ) : !report && loading ? (
        <div className="flex items-center justify-center h-64">
          <div className="w-8 h-8 border-4 border-[#FFFF00] border-t-transparent rounded-full animate-spin" />
        </div>
      ) : !report ? (
        <div className="text-center py-16 space-y-3">
          <p className="text-gray-500 text-sm">{error || "Couldn't load the analytics."}</p>
          <button onClick={() => void load(range)} className="px-4 py-2 rounded-lg border border-white/10 text-gray-300 text-xs font-bold uppercase tracking-widest hover:border-[#FFFF00]/40 hover:text-[#FFFF00] transition-all">
            Try again
          </button>
        </div>
      ) : (
        <motion.div key={report.range} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2 }} className={`space-y-4 transition-opacity ${loading ? "opacity-60" : ""}`}>
          {error && <p className="text-sm text-[#FF6B6B]">{error}</p>}

          {/* Totals; Visitors / Page views pick what the chart shows */}
          <div className="rounded-xl border border-white/[0.06] bg-[#0a0a0a] overflow-hidden">
            <div className="grid grid-cols-2 sm:grid-cols-3 divide-x divide-white/[0.06] border-b border-white/[0.06]">
              {(["visitors", "pageviews"] as Metric[]).map((m) => (
                <StatTile
                  key={m}
                  label={METRIC_LABEL[m]}
                  value={report.totals[m]}
                  previous={report.previous?.[m] ?? null}
                  rangeLabel={rangeLabel}
                  selected={metric === m}
                  onSelect={() => setMetric(m)}
                />
              ))}
              <div className="hidden sm:block p-4 sm:p-5">
                <p className="text-[10px] text-gray-500 uppercase tracking-widest">Pages per visitor</p>
                <p className="text-2xl sm:text-3xl font-bold text-white mt-2 tabular-nums">
                  {report.totals.visitors ? (report.totals.pageviews / report.totals.visitors).toFixed(1) : "—"}
                </p>
              </div>
            </div>
            <div className="p-3 sm:p-5">
              <TrendChart points={report.series} metric={metric} bucket={report.bucket} />
            </div>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <TabbedList report={report} tabs={[{ key: "pages", label: "Pages" }]} />
            <TabbedList
              report={report}
              tabs={[
                { key: "referrers", label: "Referrers" },
                { key: "countries", label: "Countries" },
                { key: "devices", label: "Devices" },
              ]}
            />
          </div>

          <EventsCard report={report} />

          <p className="text-xs text-gray-600 flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>Updated {ago(now - report.fetchedAt)}. Numbers are kept for 5 minutes.</span>
            <span>Bounce rate and people online now aren&apos;t available here. See them on Vercel.</span>
            <a href="https://vercel.com/dashboard" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-gray-400 hover:text-white underline underline-offset-2">
              Open Vercel <ExternalLink className="w-3 h-3" />
            </a>
          </p>
        </motion.div>
      )}
    </div>
  );
}

function StatTile({ label, value, previous, rangeLabel, selected, onSelect }: { label: string; value: number; previous: number | null; rangeLabel: string; selected: boolean; onSelect: () => void }) {
  const change = pctChange(value, previous);
  const up = (change ?? 0) >= 0;
  return (
    <button onClick={onSelect} aria-pressed={selected} className="relative text-left p-4 sm:p-5 transition-colors hover:bg-white/[0.02]">
      <p className="text-[10px] uppercase tracking-widest" style={{ color: selected ? "#fff" : "rgb(107 114 128)" }}>
        {label}
      </p>
      <div className="flex items-center gap-2 sm:gap-3 mt-2 flex-wrap">
        <span className="text-2xl sm:text-3xl font-bold text-white tabular-nums">{fmt(value)}</span>
        {change !== null && (
          <span
            title={`Compared with the ${rangeLabel} before (${fmt(previous ?? 0)})`}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-bold tabular-nums"
            style={{ color: up ? "#00FF41" : "#FF6B6B", background: up ? "rgba(0,255,65,0.1)" : "rgba(255,107,107,0.1)" }}
          >
            {up ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
            {up ? "+" : ""}
            {change}%
          </span>
        )}
      </div>
      {selected && <motion.span layoutId="analytics-metric" className="absolute bottom-0 left-0 right-0 h-0.5" style={{ background: ACCENT }} />}
    </button>
  );
}

// ── Chart ─────────────────────────────────────────────────────────────────────

/** Round the top of the axis up to 1, 2 or 5 × 10ⁿ, in four steps or fewer. */
function niceAxis(max: number): number[] {
  if (max <= 0) return [0, 1];
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = Math.max(1, [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag);
  const ticks: number[] = [];
  for (let v = 0; v < max + step; v += step) ticks.push(v);
  return ticks;
}

function TrendChart({ points, metric, bucket }: { points: SeriesPoint[]; metric: Metric; bucket: AnalyticsBucket }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState<number | null>(null);

  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const height = width < 520 ? 200 : 260;
  const pad = { l: 40, r: 12, t: 12, b: 26 };
  const n = points.length;
  const values = points.map((p) => p[metric]);
  const ticks = niceAxis(Math.max(0, ...values));
  const top = ticks[ticks.length - 1] || 1;
  const innerW = Math.max(1, width - pad.l - pad.r);
  const innerH = height - pad.t - pad.b;
  const x = (i: number) => pad.l + (n > 1 ? (i / (n - 1)) * innerW : innerW / 2);
  const y = (v: number) => pad.t + innerH - (v / top) * innerH;

  const line = (from: number, to: number) => points.slice(from, to + 1).map((p, k) => `${k ? "L" : "M"}${x(from + k).toFixed(1)},${y(p[metric]).toFixed(1)}`).join("");
  // The last hour/day is still going, so it's drawn dashed (like Vercel)
  const solidEnd = Math.max(0, n - 2);
  const area = n ? `${line(0, n - 1)}L${x(n - 1).toFixed(1)},${y(0)}L${x(0).toFixed(1)},${y(0)}Z` : "";
  // About one date every 70px; the last point too, unless it would crowd the one before
  const labelEvery = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(innerW / 70))));
  const labelled = new Set<number>();
  for (let i = 0; i < n; i += labelEvery) labelled.add(i);
  if ((n - 1) % labelEvery >= labelEvery * 0.6) labelled.add(n - 1);

  const pick = (clientX: number) => {
    const el = wrap.current;
    if (!el || !n) return;
    const px = clientX - el.getBoundingClientRect().left;
    setHover(Math.min(n - 1, Math.max(0, Math.round(((px - pad.l) / innerW) * (n - 1)))));
  };
  const h = hover !== null ? points[hover] : null;

  return (
    <div ref={wrap} className="relative select-none" style={{ height }}>
      {width > 0 && (
        <svg
          width={width}
          height={height}
          role="img"
          aria-label={`${METRIC_LABEL[metric]} per ${bucket}`}
          tabIndex={0}
          className="outline-none focus-visible:ring-1 focus-visible:ring-white/30 rounded"
          onPointerMove={(e) => pick(e.clientX)}
          onPointerDown={(e) => pick(e.clientX)}
          onPointerLeave={() => setHover(null)}
          onBlur={() => setHover(null)}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight") setHover((i) => Math.min(n - 1, (i ?? -1) + 1));
            if (e.key === "ArrowLeft") setHover((i) => Math.max(0, (i ?? n) - 1));
          }}
        >
          <defs>
            <linearGradient id="analytics-fill" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor={ACCENT} stopOpacity={0.16} />
              <stop offset="100%" stopColor={ACCENT} stopOpacity={0} />
            </linearGradient>
          </defs>
          {ticks.map((v) => (
            <g key={v}>
              <line x1={pad.l} x2={width - pad.r} y1={y(v)} y2={y(v)} stroke="rgba(255,255,255,0.06)" />
              <text x={pad.l - 8} y={y(v) + 3} textAnchor="end" fontSize={10} fill="rgb(107 114 128)">
                {compact.format(v)}
              </text>
            </g>
          ))}
          {points.map((p, i) =>
            labelled.has(i) ? (
              <text key={p.t} x={x(i)} y={height - 6} textAnchor={i === 0 ? "start" : i === n - 1 ? "end" : "middle"} fontSize={10} fill="rgb(107 114 128)">
                {tickLabel(p.t, bucket)}
              </text>
            ) : null,
          )}
          <path d={area} fill="url(#analytics-fill)" />
          {n > 1 && <path d={line(0, solidEnd)} fill="none" stroke={ACCENT} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />}
          {n > 1 && <path d={line(solidEnd, n - 1)} fill="none" stroke={ACCENT} strokeWidth={2} strokeDasharray="4 4" strokeLinecap="round" />}
          {h && hover !== null && (
            <g pointerEvents="none">
              <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={pad.t + innerH} stroke="rgba(255,255,255,0.25)" />
              <circle cx={x(hover)} cy={y(h[metric])} r={4.5} fill={ACCENT} stroke="#0a0a0a" strokeWidth={2} />
            </g>
          )}
        </svg>
      )}
      {h && hover !== null && (
        <div
          className="pointer-events-none absolute top-0 z-10 rounded-lg border border-white/10 bg-[#111] px-3 py-2 text-xs shadow-xl whitespace-nowrap"
          style={{ left: Math.min(Math.max(0, x(hover) - 80), Math.max(0, width - 170)) }}
        >
          <p className="text-gray-400">
            {pointLabel(h.t, bucket)}
            {hover === n - 1 ? " · so far" : ""}
          </p>
          <p className="text-white font-bold mt-1 tabular-nums">{fmt(h.visitors)} visitors</p>
          <p className="text-gray-300 tabular-nums">{fmt(h.pageviews)} page views</p>
        </div>
      )}
      {/* The same numbers as a table, for screen readers */}
      <table className="sr-only">
        <caption>
          Visitors and page views per {bucket}
        </caption>
        <thead>
          <tr>
            <th>{bucket === "hour" ? "Hour" : "Day"}</th>
            <th>Visitors</th>
            <th>Page views</th>
          </tr>
        </thead>
        <tbody>
          {points.map((p) => (
            <tr key={p.t}>
              <td>{pointLabel(p.t, bucket)}</td>
              <td>{p.visitors}</td>
              <td>{p.pageviews}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ── Lists ─────────────────────────────────────────────────────────────────────

type ListKind = "pages" | "referrers" | "countries" | "devices";

function TabbedList({ report, tabs }: { report: AnalyticsReport; tabs: { key: ListKind; label: string }[] }) {
  const [tab, setTab] = useState<ListKind>(tabs[0].key);
  const rows = report[tab];
  return (
    <div className="rounded-xl border border-white/[0.06] bg-[#0a0a0a]">
      <div className="flex items-center justify-between gap-3 px-4 sm:px-5 pt-3 border-b border-white/[0.06]">
        <div className="flex gap-4">
          {tabs.map((t) => (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              aria-pressed={tab === t.key}
              className={`relative pb-3 text-xs font-bold uppercase tracking-widest transition-colors ${tab === t.key ? "text-white" : "text-gray-500 hover:text-gray-300"}`}
            >
              {t.label}
              {tab === t.key && tabs.length > 1 && <span className="absolute bottom-0 left-0 right-0 h-0.5" style={{ background: ACCENT }} />}
            </button>
          ))}
        </div>
        <span className="pb-3 text-[10px] text-gray-500 uppercase tracking-widest">Visitors</span>
      </div>
      <TopList kind={tab} rows={rows} />
    </div>
  );
}

function TopList({ kind, rows }: { kind: ListKind; rows: TopRow[] | null }) {
  if (rows === null) return <p className="px-5 py-8 text-sm text-gray-500 text-center">Couldn&apos;t load this list. Try Refresh.</p>;
  if (!rows.length) return <p className="px-5 py-8 text-sm text-gray-500 text-center">No visits in this period.</p>;
  const max = Math.max(...rows.map((r) => r.visitors), 1);
  return (
    <ul className="p-2 sm:p-3 space-y-1">
      {rows.map((r, i) => {
        const label = topLabel(kind, r);
        const flag = kind === "countries" ? flagOf(r.value) : "";
        const link = kind === "pages" && r.value?.startsWith("/") ? r.value : kind === "referrers" && r.value ? `https://${r.value}` : null;
        return (
          <li key={`${r.value}-${i}`} className="relative rounded-md overflow-hidden" title={`${fmt(r.visitors)} visitors · ${fmt(r.pageviews)} page views`}>
            <span className="absolute inset-y-0 left-0 bg-white/[0.06]" style={{ width: `${Math.max(2, (r.visitors / max) * 100)}%` }} />
            <div className="relative flex items-center justify-between gap-3 px-3 py-2 text-sm">
              <span className={`truncate ${r.others ? "text-gray-500" : "text-gray-200"}`}>
                {flag && <span className="mr-2">{flag}</span>}
                {link ? (
                  <a href={link} target="_blank" rel="noopener noreferrer" className="hover:underline underline-offset-2">
                    {label}
                  </a>
                ) : (
                  label
                )}
              </span>
              <span className="text-white font-bold tabular-nums flex-shrink-0">{fmt(r.visitors)}</span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function EventsCard({ report }: { report: AnalyticsReport }) {
  const rows = report.events;
  return (
    <div className="rounded-xl border border-white/[0.06] bg-[#0a0a0a]">
      <div className="flex items-center justify-between gap-3 px-4 sm:px-5 py-3 border-b border-white/[0.06]">
        <p className="text-xs font-bold uppercase tracking-widest text-white">Actions on the site</p>
        <span className="text-[10px] text-gray-500 uppercase tracking-widest">Times · People</span>
      </div>
      {rows === null ? (
        <p className="px-5 py-8 text-sm text-gray-500 text-center">Couldn&apos;t load the actions. Try Refresh.</p>
      ) : !rows.length ? (
        <div className="px-5 py-8 text-center">
          <ChartLine className="w-6 h-6 text-gray-700 mx-auto mb-2" />
          <p className="text-sm text-gray-500">No actions recorded in this period.</p>
        </div>
      ) : (
        <ul className="divide-y divide-white/[0.04]">
          {rows.map((r) => (
            <li key={r.name} className="flex items-center justify-between gap-3 px-4 sm:px-5 py-2.5 text-sm" title={r.name}>
              <span className="text-gray-200 truncate">{eventLabel(r.name)}</span>
              <span className="flex-shrink-0 tabular-nums">
                <span className="text-white font-bold">{fmt(r.count)}</span>
                <span className="text-gray-500"> · {fmt(r.visitors)}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SetupCard() {
  return (
    <div className="rounded-xl border border-dashed border-white/10 p-6 sm:p-8 max-w-2xl">
      <ChartLine className="w-7 h-7 text-gray-600 mb-3" />
      <p className="text-white font-bold">Analytics isn&apos;t connected to Vercel yet</p>
      <p className="text-gray-400 text-sm mt-1">This page reads the same numbers as Vercel&apos;s Analytics tab. To connect it:</p>
      <ol className="mt-4 space-y-2 text-sm text-gray-300 list-decimal pl-5">
        <li>
          In Vercel, open <b>Account Settings → Tokens</b> and create a token. Give it an expiry date.
        </li>
        <li>
          In the dine-at-night project, open <b>Settings → Environment Variables</b> and add <code className="text-[#FFFF00]">WEB_ANALYTICS_TOKEN</code> with that token, for Production.
        </li>
        <li>Redeploy, then open this page again.</li>
      </ol>
    </div>
  );
}
