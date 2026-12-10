"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AtSign, ChartLine, Facebook, Globe, Instagram, Link2, Linkedin, Maximize2, MessageCircle, Music2, RefreshCw, Search, TrendingDown, TrendingUp, Youtube } from "lucide-react";
import { adminFetch } from "@/lib/adminSessionClient";
import {
  ANALYTICS_RANGES,
  DEFAULT_RANGE,
  eventLabel,
  pctChange,
  referrerBrand,
  sharePct,
  topLabel,
  type AnalyticsBucket,
  type AnalyticsRange,
  type AnalyticsReport,
  type FullList,
  type FullListKind,
  type ListKind,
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
const pointLabel = (t: number, b: AnalyticsBucket) =>
  b === "hour" ? `${longHourFmt.format(t)} (Lagos)` : b === "week" ? `Week of ${longDayFmt.format(t)}` : longDayFmt.format(t);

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
  const [viewAll, setViewAll] = useState<ViewAll | null>(null);
  const closeViewAll = useCallback(() => setViewAll(null), []);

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
      // Never leave another period's numbers under this period's button
      setReport((prev) => (prev?.range === r ? prev : null));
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
            <TabbedList report={report} onViewAll={setViewAll} tabs={[{ key: "pages", label: "Pages" }, { key: "routes", label: "Routes" }]} />
            <TabbedList report={report} onViewAll={setViewAll} tabs={[{ key: "referrers", label: "Referrers" }, { key: "utm", label: "UTM Parameters" }]} />
          </div>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            <TabbedList report={report} onViewAll={setViewAll} share tabs={[{ key: "countries", label: "Countries" }]} />
            <TabbedList report={report} onViewAll={setViewAll} share tabs={[{ key: "devices", label: "Devices" }, { key: "browsers", label: "Browsers" }]} />
            <TabbedList report={report} onViewAll={setViewAll} share tabs={[{ key: "os", label: "Operating Systems" }]} />
          </div>

          <EventsCard report={report} onViewAll={setViewAll} />

          <p className="text-xs text-gray-600">
            Updated {ago(now - report.fetchedAt)}. Numbers are kept for 5 minutes{report.bucket === "week" ? "; 90 days is shown week by week" : ""}.
          </p>
        </motion.div>
      )}
      <AnimatePresence>{report && viewAll && <FullListModal key={viewAll.kind} report={report} view={viewAll} onClose={closeViewAll} />}</AnimatePresence>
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
            <th>{bucket === "hour" ? "Hour" : bucket === "week" ? "Week" : "Day"}</th>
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

/** 9.4K like Vercel from 1,000 up; the exact number is in the row's tooltip. */
const countFmt = (n: number) => (n >= 1000 ? compact.format(n) : fmt(n));

/** Cards show about six rows; the rest fade out and "View all" opens the full list. */
const CARD_LIST_H = "h-[272px]";
const CARD_ROWS = 6;

type Tab = { key: ListKind; label: string };
/** What the "View all" window shows */
type ViewAll = { kind: FullListKind; title: string; share: boolean };

function Bar({ pct }: { pct: number }) {
  return <span className="absolute inset-y-0 left-0 bg-white/[0.06]" style={{ width: `${Math.max(2, pct)}%` }} />;
}

/** The name side of a row: flag or site logo, then the name (a link for pages and sites). */
function RowLabel({ kind, r, flags }: { kind: ListKind; r: TopRow; flags: FlagMap | null }) {
  const label = topLabel(kind, r);
  const link = r.others
    ? null
    : kind === "pages" && r.value?.startsWith("/")
      ? r.value
      : kind === "referrers" && r.value && !r.value.includes(" ") && r.value.includes(".") && !r.value.startsWith("com.")
        ? `https://${r.value}`
        : null;
  const icon = r.others ? null : kind === "countries" ? <CountryFlag code={r.value} flags={flags} /> : kind === "referrers" ? <ReferrerIcon host={r.value} /> : null;
  const text = kind === "routes" ? <RouteLabel route={label} /> : label;
  return (
    <span className={`flex items-center gap-2.5 min-w-0 ${r.others ? "text-gray-500" : "text-gray-200"}`}>
      {icon}
      <span className="truncate">
        {link ? (
          <a href={link} target="_blank" rel="noopener noreferrer" className="hover:underline underline-offset-2">
            {text}
          </a>
        ) : (
          text
        )}
      </span>
    </span>
  );
}

function CardHeader({ children, columns }: { children: React.ReactNode; columns: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 px-4 sm:px-5 pt-3 border-b border-white/[0.06]">
      <div className="flex gap-4 overflow-x-auto">{children}</div>
      <span className="pb-3 flex gap-4 text-[10px] text-gray-500 uppercase tracking-widest flex-shrink-0">{columns}</span>
    </div>
  );
}

function TabButton({ on, label, onClick }: { on: boolean; label: string; onClick?: () => void }) {
  return (
    <button
      onClick={onClick}
      aria-pressed={on}
      className={`relative pb-3 text-xs font-bold uppercase tracking-widest whitespace-nowrap transition-colors ${on ? "text-white" : "text-gray-500 hover:text-gray-300"}`}
    >
      {label}
      {on && <span className="absolute bottom-0 left-0 right-0 h-0.5" style={{ background: ACCENT }} />}
    </button>
  );
}

/** The card's list area: fixed height, the rows past the sixth fade out. */
function CardBody({ children, more }: { children: React.ReactNode; more: boolean }) {
  return (
    <div className={`relative ${CARD_LIST_H} overflow-hidden`}>
      {children}
      {more && <span className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-[#0a0a0a] to-transparent" />}
    </div>
  );
}

/** Shows on hover on a computer, always on a phone (no hover there). */
function ViewAllButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="absolute bottom-3 left-1/2 -translate-x-1/2 flex items-center gap-1.5 rounded-full border border-white/15 bg-[#151515]/95 px-3.5 py-1.5 text-[10px] font-bold uppercase tracking-widest text-gray-200 shadow-lg backdrop-blur transition-opacity hover:border-white/30 hover:text-white lg:opacity-0 lg:group-hover:opacity-100 focus-visible:opacity-100"
    >
      <Maximize2 className="w-3 h-3" /> View all
    </button>
  );
}

/** A card with one or more lists; `share` shows % of all visitors instead of counts. */
function TabbedList({ report, tabs, share = false, onViewAll }: { report: AnalyticsReport; tabs: Tab[]; share?: boolean; onViewAll: (v: ViewAll) => void }) {
  const [tab, setTab] = useState<ListKind>(tabs[0].key);
  const rows = report.lists[tab];
  const locked = tab === "utm" && report.utmLocked;
  return (
    <div className="group relative rounded-xl border border-white/[0.06] bg-[#0a0a0a] min-w-0">
      <CardHeader columns={<span>Visitors</span>}>
        {tabs.map((t) => (
          <TabButton key={t.key} on={tab === t.key} label={t.label} onClick={() => setTab(t.key)} />
        ))}
      </CardHeader>
      <CardBody more={!locked && (rows?.length ?? 0) > CARD_ROWS}>
        <TopList kind={tab} rows={rows} share={share} total={report.totals.visitors} locked={locked} />
      </CardBody>
      {!locked && !!rows?.length && <ViewAllButton onClick={() => onViewAll({ kind: tab, title: tabs.find((t) => t.key === tab)?.label ?? "", share })} />}
    </div>
  );
}

function TopList({ kind, rows, share, total, locked }: { kind: ListKind; rows: TopRow[] | null; share: boolean; total: number; locked: boolean }) {
  const flags = useFlags(kind === "countries");
  if (locked) {
    return (
      <p className="px-5 py-8 text-sm text-gray-500 text-center">
        UTM tracking (utm_source, utm_campaign…) needs Vercel&apos;s Web Analytics Plus add-on, $10 a month. Once it&apos;s on in Vercel, this list fills in by itself.
      </p>
    );
  }
  if (rows === null) return <p className="px-5 py-8 text-sm text-gray-500 text-center">Couldn&apos;t load this list. Try Refresh.</p>;
  if (!rows.length) return <p className="px-5 py-8 text-sm text-gray-500 text-center">No visits in this period.</p>;
  const max = Math.max(...rows.map((r) => r.visitors), 1);
  return (
    <ul className="p-2 sm:p-3 space-y-1">
      {rows.map((r, i) => (
        <li key={`${r.value}-${i}`} className="relative rounded-md overflow-hidden" title={`${topLabel(kind, r)}: ${fmt(r.visitors)} visitors · ${fmt(r.pageviews)} page views`}>
          <Bar pct={(r.visitors / max) * 100} />
          <div className="relative flex items-center justify-between gap-3 px-3 py-2 text-sm">
            <RowLabel kind={kind} r={r} flags={flags} />
            <span className="text-white font-bold tabular-nums flex-shrink-0">{share ? sharePct(r.visitors, total) : countFmt(r.visitors)}</span>
          </div>
        </li>
      ))}
    </ul>
  );
}

function EventsCard({ report, onViewAll }: { report: AnalyticsReport; onViewAll: (v: ViewAll) => void }) {
  const rows = report.events;
  const max = Math.max(...(rows ?? []).map((r) => r.visitors), 1);
  return (
    <div className="group relative rounded-xl border border-white/[0.06] bg-[#0a0a0a]">
      <CardHeader
        columns={
          <>
            <span className="w-16 text-right">Visitors</span>
            <span className="w-12 text-right">Total</span>
          </>
        }
      >
        <TabButton on label="Events" />
      </CardHeader>
      <CardBody more={(rows?.length ?? 0) > CARD_ROWS}>
        {rows === null ? (
          <p className="px-5 py-8 text-sm text-gray-500 text-center">Couldn&apos;t load the events. Try Refresh.</p>
        ) : !rows.length ? (
          <div className="px-5 py-8 text-center">
            <ChartLine className="w-6 h-6 text-gray-700 mx-auto mb-2" />
            <p className="text-sm text-gray-500">No events recorded in this period.</p>
          </div>
        ) : (
          <ul className="p-2 sm:p-3 space-y-1">
            {rows.map((r) => (
              <li key={r.name} className="relative rounded-md overflow-hidden" title={`${r.name}: ${fmt(r.visitors)} visitors · ${fmt(r.count)} times`}>
                <Bar pct={(r.visitors / max) * 100} />
                <div className="relative flex items-center justify-between gap-3 px-3 py-2 text-sm">
                  <span className="text-gray-200 truncate">{eventLabel(r.name)}</span>
                  <span className="flex gap-4 flex-shrink-0 tabular-nums font-bold">
                    <span className="w-16 text-right text-white">{countFmt(r.visitors)}</span>
                    <span className="w-12 text-right text-gray-300">{countFmt(r.count)}</span>
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardBody>
      {!!rows?.length && <ViewAllButton onClick={() => onViewAll({ kind: "events", title: "Events", share: false })} />}
    </div>
  );
}

/** "View all": the whole list (up to 100) with search, visitors and page views. */
function FullListModal({ report, view, onClose }: { report: AnalyticsReport; view: ViewAll; onClose: () => void }) {
  const [list, setList] = useState<FullList | null>(null);
  const [error, setError] = useState("");
  const [q, setQ] = useState("");
  const isEvents = view.kind === "events";
  const kind = (isEvents ? "pages" : view.kind) as ListKind;
  const flags = useFlags(view.kind === "countries");

  useEffect(() => {
    let live = true;
    adminFetch(`/api/admin/analytics?range=${report.range}&list=${view.kind}`, { cache: "no-store" })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
        if (live) setList(data.list);
      })
      .catch((err) => {
        console.error("[admin/analytics] full list failed:", err);
        if (live) setError("Couldn't load the full list, so this shows the top ones. Try again in a minute.");
      });
    return () => {
      live = false;
    };
  }, [report.range, view.kind]);

  // Esc closes; the page behind doesn't scroll
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [onClose]);

  const needle = q.trim().toLowerCase();
  const rows = isEvents ? [] : (list?.rows ?? report.lists[kind] ?? []);
  const events = isEvents ? (list?.events ?? report.events ?? []) : [];
  const shownRows = needle ? rows.filter((r) => `${topLabel(kind, r)} ${r.value ?? ""}`.toLowerCase().includes(needle)) : rows;
  const shownEvents = needle ? events.filter((e) => `${eventLabel(e.name)} ${e.name}`.toLowerCase().includes(needle)) : events;
  const max = Math.max(...(isEvents ? events : rows).map((r) => r.visitors), 1);
  const total = report.totals.visitors;
  const count = isEvents ? shownEvents.length : shownRows.length;

  return (
    <motion.div className="fixed inset-0 z-[100] flex items-center justify-center p-3 sm:p-6" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={onClose} />
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label={view.title}
        initial={{ y: 12, scale: 0.98 }}
        animate={{ y: 0, scale: 1 }}
        exit={{ y: 12, scale: 0.98 }}
        className="relative w-full max-w-3xl max-h-[88vh] flex flex-col rounded-2xl border border-white/10 bg-[#0a0a0a] shadow-2xl"
      >
        <div className="flex items-center justify-between gap-3 px-5 sm:px-6 pt-5 pb-4 border-b border-white/[0.06]">
          <p className="text-white font-bold uppercase tracking-widest text-sm">{view.title}</p>
          <span className="flex gap-4 text-[10px] text-gray-500 uppercase tracking-widest">
            <span className="w-16 text-right">Visitors</span>
            <span className="w-20 text-right">{isEvents ? "Total" : "Page views"}</span>
          </span>
        </div>
        <div className="px-3 sm:px-4 pt-3">
          <label className="flex items-center gap-2 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2.5 focus-within:border-white/30">
            <Search className="w-4 h-4 text-gray-500" />
            <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" className="w-full bg-transparent text-sm text-white placeholder:text-gray-600 focus:outline-none" />
          </label>
          {error && <p className="mt-2 text-xs text-[#FF6B6B]">{error}</p>}
          {!list && !error && <p className="mt-2 text-xs text-gray-500">Loading the full list…</p>}
        </div>
        <div className="flex-1 overflow-y-auto p-3 sm:p-4">
          {count === 0 ? (
            <p className="py-10 text-center text-sm text-gray-500">{needle ? "Nothing matches that search." : "Nothing in this period."}</p>
          ) : (
            <ul className="space-y-1">
              {isEvents
                ? shownEvents.map((e) => (
                    <li key={e.name} className="relative rounded-md overflow-hidden" title={`${e.name}: ${fmt(e.visitors)} visitors · ${fmt(e.count)} times`}>
                      <Bar pct={(e.visitors / max) * 100} />
                      <div className="relative flex items-center justify-between gap-3 px-3 py-2.5 text-sm">
                        <span className="text-gray-200 truncate">{eventLabel(e.name)}</span>
                        <span className="flex gap-4 flex-shrink-0 tabular-nums">
                          <span className="w-16 text-right text-white font-bold">{countFmt(e.visitors)}</span>
                          <span className="w-20 text-right text-gray-300 font-bold">{countFmt(e.count)}</span>
                        </span>
                      </div>
                    </li>
                  ))
                : shownRows.map((r, i) => (
                    <li key={`${r.value}-${i}`} className="relative rounded-md overflow-hidden" title={`${topLabel(kind, r)}: ${fmt(r.visitors)} visitors · ${fmt(r.pageviews)} page views`}>
                      <Bar pct={(r.visitors / max) * 100} />
                      <div className="relative flex items-center justify-between gap-3 px-3 py-2.5 text-sm">
                        <RowLabel kind={kind} r={r} flags={flags} />
                        <span className="flex items-center gap-4 flex-shrink-0 tabular-nums">
                          {view.share && <span className="hidden sm:inline text-gray-500 border-r border-white/10 pr-3">{sharePct(r.visitors, total)}</span>}
                          <span className="w-16 text-right text-white font-bold">{countFmt(r.visitors)}</span>
                          <span className="w-20 text-right text-gray-300 font-bold">{countFmt(r.pageviews)}</span>
                        </span>
                      </div>
                    </li>
                  ))}
            </ul>
          )}
        </div>
        <div className="p-3 sm:p-4 border-t border-white/[0.06]">
          <button onClick={onClose} className="w-full rounded-lg border border-white/10 py-2.5 text-sm font-bold text-gray-200 hover:border-white/30 hover:text-white transition-colors">
            Close
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}

/** "/tickets/[reference]" with the [reference] part shown as a chip, like Vercel. */
function RouteLabel({ route }: { route: string }) {
  return (
    <>
      {route.split(/(\[[^\]]+\])/).map((part, i) =>
        part.startsWith("[") ? (
          <span key={i} className="mx-0.5 px-1 rounded border border-white/15 font-mono text-[12px] text-gray-400">
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </>
  );
}

// Flags as SVGs (country-flag-icons): emoji flags don't show on Windows. Loaded once,
// only when a country list is on screen (~150 KB gzipped for every country).
type FlagMap = Record<string, string>;
let flagsPromise: Promise<FlagMap> | null = null;
function useFlags(on: boolean): FlagMap | null {
  const [flags, setFlags] = useState<FlagMap | null>(null);
  useEffect(() => {
    if (!on) return;
    let live = true;
    flagsPromise ??= import("country-flag-icons/string/3x2").then((m) => m as unknown as FlagMap);
    flagsPromise.then((m) => live && setFlags(m)).catch((err) => {
      flagsPromise = null;
      console.error("[admin/analytics] flags not loaded:", err);
    });
    return () => {
      live = false;
    };
  }, [on]);
  return flags;
}

function CountryFlag({ code, flags }: { code: string | null; flags: FlagMap | null }) {
  const svg = code && /^[A-Z]{2}$/i.test(code) ? flags?.[code.toUpperCase()] : undefined;
  if (!svg) return <span className="w-5 h-[13px] rounded-[2px] bg-white/10 flex-shrink-0" aria-hidden />;
  // eslint-disable-next-line @next/next/no-img-element -- a tiny inline SVG, nothing for next/image to do
  return <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`} alt="" className="w-5 h-[13px] rounded-[2px] object-cover flex-shrink-0" />;
}

function ReferrerIcon({ host }: { host: string | null }) {
  const box = "w-5 h-5 flex items-center justify-center flex-shrink-0";
  if (!host) return <span className={box}><Link2 className="w-4 h-4 text-gray-500" /></span>;
  switch (referrerBrand(host)) {
    case "instagram":
      return <span className={`${box} rounded-md`} style={{ background: "radial-gradient(circle at 30% 107%, #fdf497 0%, #fd5949 45%, #d6249f 60%, #285AEB 90%)" }}><Instagram className="w-3.5 h-3.5 text-white" /></span>;
    case "facebook":
      return <span className={`${box} rounded-full bg-[#1877F2]`}><Facebook className="w-3 h-3 text-white" fill="white" strokeWidth={0} /></span>;
    case "google":
      return <span className={`${box} rounded-full bg-white text-[12px] font-black text-[#4285F4]`}>G</span>;
    case "paystack":
      return (
        <span className={`${box} rounded bg-[#011B33]`}>
          <svg viewBox="0 0 16 16" className="w-3 h-3" aria-hidden>
            {[2, 5.5, 9, 12.5].map((y, i) => (
              <rect key={y} x={2} y={y} width={i === 2 ? 9 : 12} height={2} rx={0.5} fill="#00C3F7" />
            ))}
          </svg>
        </span>
      );
    case "threads":
      return <span className={`${box} rounded-md bg-white`}><AtSign className="w-3.5 h-3.5 text-black" /></span>;
    case "tiktok":
      return <span className={`${box} rounded-md bg-black border border-white/15`}><Music2 className="w-3 h-3 text-white" /></span>;
    case "x":
      return <span className={`${box} rounded-md bg-black border border-white/15 text-[11px] font-black text-white`}>X</span>;
    case "youtube":
      return <span className={`${box} rounded-md bg-[#FF0000]`}><Youtube className="w-3.5 h-3.5 text-white" /></span>;
    case "linkedin":
      return <span className={`${box} rounded bg-[#0A66C2]`}><Linkedin className="w-3 h-3 text-white" /></span>;
    case "whatsapp":
      return <span className={`${box} rounded-full bg-[#25D366]`}><MessageCircle className="w-3 h-3 text-white" /></span>;
    default:
      return <span className={box}><Globe className="w-4 h-4 text-gray-500" /></span>;
  }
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
        <li>
          Also add <code className="text-[#FFFF00]">WEB_ANALYTICS_TEAM</code>: the team part of a deployment address (dine-at-night-xxxx-<b>muizs-projects-…</b>.vercel.app).
        </li>
        <li>Redeploy, then open this page again.</li>
      </ol>
    </div>
  );
}
