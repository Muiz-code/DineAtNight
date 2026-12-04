"use client";

/**
 * Dashboard charts for one event: ticket sales per day (columns) and tickets
 * sold per ticket type against each type's cap. Plain HTML — no chart library.
 * Figures come from lib/salesStats.ts.
 */

import { useMemo, useState } from "react";
import type { DanEvent, DanTicket } from "@/lib/firestore";
import { niceTicks, salesByTier, salesOverTime, type SalesBucket } from "@/lib/salesStats";

const YELLOW = "#FFFF00";

const naira = (n: number) => `₦${Math.round(n).toLocaleString("en-NG")}`;

/** ₦600k, ₦1.2m — for axis ticks and the peak label. */
const nairaShort = (n: number) => {
  if (n >= 1_000_000) return `₦${+(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}m`;
  if (n >= 1_000) return `₦${+(n / 1_000).toFixed(n >= 100_000 ? 0 : 1)}k`;
  return `₦${n}`;
};

const dayLabel = (startMs: number, long = false) =>
  new Date(startMs).toLocaleDateString("en-GB", {
    timeZone: "Africa/Lagos",
    ...(long ? { weekday: "short" } : {}),
    day: "numeric",
    month: "short",
  });

const bucketLabel = (b: SalesBucket, unit: "day" | "week", long = false) =>
  unit === "week" ? `Week of ${dayLabel(b.startMs)}` : dayLabel(b.startMs, long);

/** The event to show first: the next active event, else the most recent one. */
function defaultEvent(events: DanEvent[], now: number): DanEvent | undefined {
  const active = events.filter((e) => e.status === "active");
  const pool = active.length ? active : events;
  const upcoming = pool.filter((e) => (e.date?.seconds ?? 0) * 1000 >= now - 86_400_000);
  const soonest = upcoming.sort((a, b) => (a.date?.seconds ?? 0) - (b.date?.seconds ?? 0))[0];
  return soonest ?? pool[0];
}

export default function SalesCharts({ events, tickets, loading }: {
  events: DanEvent[];
  tickets: DanTicket[];
  loading: boolean;
}) {
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [now] = useState(() => Date.now());
  const event = events.find((e) => e.id === pickedId) ?? defaultEvent(events, now);

  const series = useMemo(
    () => (event?.id ? salesOverTime(tickets, event.id, { nowMs: now, eventMs: (event.date?.seconds ?? 0) * 1000 || null }) : null),
    [tickets, event, now],
  );
  const tiers = useMemo(() => (event ? salesByTier(event, tickets) : []), [tickets, event]);

  if (!loading && !event) return null;

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h2 className="text-sm font-bold text-white uppercase tracking-widest">Sales</h2>
        {events.length > 1 && event && (
          <select
            value={event.id}
            onChange={(e) => setPickedId(e.target.value)}
            aria-label="Event"
            className="bg-[#0a0a0a] border border-white/10 rounded-lg px-3 py-1.5 text-xs text-white max-w-[60vw] truncate focus:outline-none focus:border-[#FFFF00]/50"
          >
            {events.map((e) => (
              <option key={e.id} value={e.id}>{e.title}{e.edition && e.edition !== e.title ? ` · ${e.edition}` : ""}</option>
            ))}
          </select>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-5 gap-3 sm:gap-4">
        <div className="lg:col-span-3 rounded-xl border border-white/8 bg-[#0a0a0a] p-4 sm:p-5 min-w-0">
          <SalesOverTime series={series} loading={loading} />
        </div>
        <div className="lg:col-span-2 rounded-xl border border-white/8 bg-[#0a0a0a] p-4 sm:p-5 min-w-0">
          <TicketsByType tiers={tiers} loading={loading} />
        </div>
      </div>
    </section>
  );
}

/* ── Sales per day ──────────────────────────────────────────── */

function SalesOverTime({ series, loading }: { series: ReturnType<typeof salesOverTime> | null; loading: boolean }) {
  const [view, setView] = useState<"chart" | "table">("chart");
  const [active, setActive] = useState<number | null>(null);

  const unit = series?.unit ?? "day";
  const buckets = series?.buckets ?? [];
  const max = Math.max(0, ...buckets.map((b) => b.amount));
  const ticks = niceTicks(max);
  const top = ticks[ticks.length - 1];
  const peak = max > 0 ? buckets.findIndex((b) => b.amount === max) : -1;

  // A handful of date labels along the bottom: first, last and evenly between.
  const labelAt = useMemo(() => {
    const n = buckets.length;
    const want = Math.min(n, 5);
    const set = new Set<number>();
    for (let i = 0; i < want; i++) set.add(want === 1 ? 0 : Math.round((i * (n - 1)) / (want - 1)));
    return set;
  }, [buckets.length]);

  return (
    <>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-gray-500 text-[10px] uppercase tracking-widest">Ticket sales per {unit}</p>
          <p className="text-white text-sm mt-1">
            {loading || !series ? "—" : series.totalTickets === 0 ? "No sales yet" : (
              <>
                <span className="font-bold">{naira(series.totalAmount)}</span>
                <span className="text-gray-500"> · {series.totalTickets.toLocaleString()} tickets</span>
              </>
            )}
          </p>
          {peak >= 0 && (
            <p className="text-gray-600 text-[11px] mt-0.5">
              Best {unit}: {bucketLabel(buckets[peak], unit, true)}, {naira(max)}
            </p>
          )}
        </div>
        {buckets.length > 0 && (
          <div className="flex rounded-lg border border-white/10 p-0.5 shrink-0" role="group" aria-label="View">
            {(["chart", "table"] as const).map((v) => (
              <button
                key={v}
                onClick={() => setView(v)}
                aria-pressed={view === v}
                className={`px-2.5 py-1 rounded-md text-[11px] capitalize transition-colors ${view === v ? "bg-white/10 text-white" : "text-gray-500 hover:text-gray-300"}`}
              >
                {v}
              </button>
            ))}
          </div>
        )}
      </div>

      {loading ? (
        <div className="mt-5 h-[200px] rounded-lg bg-white/[0.03] animate-pulse" />
      ) : buckets.length === 0 ? (
        <p className="mt-5 h-[120px] flex items-center justify-center text-gray-600 text-sm">Sales will show here once tickets sell.</p>
      ) : view === "table" ? (
        <div className="mt-4 max-h-[240px] overflow-y-auto">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-[#0a0a0a]">
              <tr className="text-gray-600 text-[10px] uppercase tracking-widest">
                <th className="text-left font-normal py-2">{unit === "week" ? "Week" : "Day"}</th>
                <th className="text-right font-normal py-2">Tickets</th>
                <th className="text-right font-normal py-2">Sales</th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {[...buckets].reverse().map((b) => (
                <tr key={b.key} className="border-t border-white/5">
                  <td className="py-1.5 text-gray-400">{bucketLabel(b, unit, true)}</td>
                  <td className="py-1.5 text-right text-gray-300">{b.tickets}</td>
                  <td className="py-1.5 text-right text-white">{naira(b.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="mt-5 flex gap-2" onMouseLeave={() => setActive(null)}>
          {/* Y axis */}
          <div className="relative w-10 shrink-0 h-[180px]" aria-hidden>
            {ticks.map((t) => (
              <span key={t} className="absolute right-0 text-[10px] text-gray-600" style={{ bottom: `${(t / top) * 100}%`, transform: "translateY(50%)" }}>
                {nairaShort(t)}
              </span>
            ))}
          </div>

          <div className="flex-1 min-w-0">
            {/* Plot */}
            <div className="relative h-[180px]">
              {ticks.map((t) => (
                <div key={t} className="absolute inset-x-0 border-t" style={{ bottom: `${(t / top) * 100}%`, borderColor: t === 0 ? "rgba(255,255,255,0.18)" : "rgba(255,255,255,0.06)" }} />
              ))}
              <div className={`absolute inset-0 flex items-end ${buckets.length > 40 ? "gap-px" : "gap-[2px]"}`}>
                {buckets.map((b, i) => {
                  const h = (b.amount / top) * 100;
                  const isActive = active === i;
                  const dim = active != null && !isActive;
                  const align = i < buckets.length * 0.2 ? "left-0" : i > buckets.length * 0.8 ? "right-0" : "left-1/2 -translate-x-1/2";
                  return (
                    <button
                      key={b.key}
                      type="button"
                      className="relative flex-1 h-full flex items-end justify-center focus:outline-none group"
                      onMouseEnter={() => setActive(i)}
                      onFocus={() => setActive(i)}
                      onBlur={() => setActive(null)}
                      onClick={() => setActive(isActive ? null : i)}
                      aria-label={`${bucketLabel(b, unit, true)}: ${naira(b.amount)}, ${b.tickets} ticket${b.tickets === 1 ? "" : "s"}`}
                    >
                      {b.amount > 0 && (
                        <span
                          className="block w-full max-w-[24px] rounded-t-[4px] transition-opacity group-focus-visible:outline group-focus-visible:outline-1 group-focus-visible:outline-white"
                          style={{ height: `${Math.max(h, 1)}%`, background: YELLOW, opacity: dim ? 0.35 : 1 }}
                        />
                      )}
                      {i === peak && active == null && (
                        <span className="absolute text-[10px] text-gray-300 whitespace-nowrap pointer-events-none" style={{ bottom: `calc(${h}% + 4px)` }}>
                          {nairaShort(b.amount)}
                        </span>
                      )}
                      {isActive && (
                        <span
                          className={`absolute z-10 ${align} pointer-events-none rounded-lg border border-white/10 bg-[#161616] px-2.5 py-1.5 text-left shadow-lg whitespace-nowrap`}
                          style={{ bottom: `calc(${Math.min(h, 70)}% + 8px)` }}
                        >
                          <span className="block text-white text-xs font-bold">{naira(b.amount)}</span>
                          <span className="block text-gray-400 text-[11px]">{b.tickets} ticket{b.tickets === 1 ? "" : "s"}</span>
                          <span className="block text-gray-600 text-[10px]">{bucketLabel(b, unit, true)}</span>
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* X axis */}
            <div className="relative h-5 mt-1.5" aria-hidden>
              {buckets.map((b, i) => labelAt.has(i) && (
                <span
                  key={b.key}
                  className="absolute top-0 text-[10px] text-gray-600 whitespace-nowrap"
                  style={
                    i === 0 ? { left: 0 }
                    : i === buckets.length - 1 ? { right: 0 }
                    : { left: `${((i + 0.5) / buckets.length) * 100}%`, transform: "translateX(-50%)" }
                  }
                >
                  {dayLabel(b.startMs)}
                </span>
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/* ── Tickets by type ────────────────────────────────────────── */

function TicketsByType({ tiers, loading }: { tiers: ReturnType<typeof salesByTier>; loading: boolean }) {
  // Every bar shares one scale, so a longer track really is a bigger tier.
  const scale = Math.max(1, ...tiers.map((t) => Math.max(t.limit ?? 0, t.sold)));
  const sold = tiers.reduce((s, t) => s + t.sold, 0);
  const cap = tiers.every((t) => t.limit != null) ? tiers.reduce((s, t) => s + (t.limit ?? 0), 0) : null;

  return (
    <>
      <p className="text-gray-500 text-[10px] uppercase tracking-widest">Tickets by type</p>
      <p className="text-white text-sm mt-1">
        {loading ? "—" : (
          <>
            <span className="font-bold">{sold.toLocaleString()}</span>
            <span className="text-gray-500">{cap ? ` of ${cap.toLocaleString()} sold` : " sold"}</span>
          </>
        )}
      </p>

      {loading ? (
        <div className="mt-5 space-y-4">
          {Array.from({ length: 4 }).map((_, i) => <div key={i} className="h-8 rounded bg-white/[0.03] animate-pulse" />)}
        </div>
      ) : tiers.length === 0 ? (
        <p className="mt-5 text-gray-600 text-sm">No ticket types yet.</p>
      ) : (
        <ul className="mt-4 space-y-3.5">
          {tiers.map((t) => {
            const left = t.limit != null ? Math.max(0, t.limit - t.sold) : null;
            return (
              <li key={t.name}>
                <div className="flex items-baseline justify-between gap-3">
                  <p className="text-gray-300 text-xs truncate">{t.name}</p>
                  <p className="text-white text-xs font-bold shrink-0">
                    {t.sold}
                    {t.limit != null && <span className="text-gray-600 font-normal"> / {t.limit}</span>}
                  </p>
                </div>
                <div className="relative h-2 mt-1.5" title={`${t.name}: ${t.sold} sold${t.limit != null ? ` of ${t.limit}` : ""}`}>
                  {t.limit != null && (
                    <div className="absolute inset-y-0 left-0 rounded-full bg-white/8" style={{ width: `${(t.limit / scale) * 100}%` }} />
                  )}
                  {t.sold > 0 && (
                    <div className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${(t.sold / scale) * 100}%`, background: YELLOW }} />
                  )}
                </div>
                <p className="text-gray-600 text-[11px] mt-1">
                  {naira(t.amount)}
                  {left === 0 ? " · Sold out" : left != null ? ` · ${left} left` : " · No cap"}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
