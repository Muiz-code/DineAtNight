/**
 * Figures behind the dashboard's sales charts (app/admin/_components/SalesCharts.tsx).
 * Pure functions so they can be tested without Firestore.
 *
 * Counts only paid public tickets (not pending checkouts, not vendor staff
 * passes). A guest ticket ("send tickets to different emails") is one
 * admission with amount 0 — the money sits on the buyer's ticket.
 */

import type { DanEvent, DanTicket } from "./firestore";
import { isStaffPass } from "./staffPassRules";

const DAY_MS = 86_400_000;
const LAGOS_OFFSET_MS = 3_600_000; // Lagos is UTC+1 all year (no daylight saving)

export interface SalesBucket {
  /** Start of the day (or week), as a Lagos calendar date "YYYY-MM-DD". */
  key: string;
  /** Start of the bucket in ms (midnight Lagos). */
  startMs: number;
  /** Ticket sales in naira. */
  amount: number;
  /** Admissions sold. */
  tickets: number;
}

export interface SalesSeries {
  unit: "day" | "week";
  buckets: SalesBucket[];
  totalAmount: number;
  totalTickets: number;
}

export interface TierSales {
  name: string;
  sold: number;
  limit: number | null;
  amount: number; // naira
}

const ms = (t: { seconds: number } | undefined | null) => (t ? t.seconds * 1000 : null);

/** Midnight Lagos (as UTC ms) of the day `t` falls on. */
export const lagosDayStart = (t: number) => Math.floor((t + LAGOS_OFFSET_MS) / DAY_MS) * DAY_MS - LAGOS_OFFSET_MS;

const dayKey = (start: number) => new Date(start + LAGOS_OFFSET_MS).toISOString().slice(0, 10);

/** Monday of the Lagos week `dayStart` is in. */
const weekStart = (dayStart: number) => {
  const weekday = new Date(dayStart + LAGOS_OFFSET_MS).getUTCDay(); // 0 = Sunday
  return dayStart - ((weekday + 6) % 7) * DAY_MS;
};

export const soldTickets = (tickets: DanTicket[], eventId: string) =>
  tickets.filter((t) => t.eventId === eventId && t.status !== "pending" && !isStaffPass(t));

/**
 * Sales per day for one event, from the first sale to today (or the event day,
 * once it has passed). Days with no sales are included as 0. Past `maxDays`
 * days the series is grouped by week (Monday to Sunday) so the columns stay readable.
 */
export function salesOverTime(
  tickets: DanTicket[],
  eventId: string,
  opts: { nowMs: number; eventMs?: number | null; maxDays?: number },
): SalesSeries {
  const sold = soldTickets(tickets, eventId).filter((t) => ms(t.purchasedAt) != null);
  const empty: SalesSeries = { unit: "day", buckets: [], totalAmount: 0, totalTickets: 0 };
  if (sold.length === 0) return empty;

  const times = sold.map((t) => ms(t.purchasedAt)!);
  const first = lagosDayStart(Math.min(...times));
  const lastSale = lagosDayStart(Math.max(...times));
  const today = lagosDayStart(opts.nowMs);
  const eventDay = opts.eventMs ? lagosDayStart(opts.eventMs) : null;
  const end = Math.max(lastSale, eventDay != null ? Math.min(today, eventDay) : today);

  const days = Math.round((end - first) / DAY_MS) + 1;
  const unit = days > (opts.maxDays ?? 45) ? "week" : "day";
  const bucketOf = (t: number) => (unit === "week" ? weekStart(lagosDayStart(t)) : lagosDayStart(t));
  const step = unit === "week" ? 7 * DAY_MS : DAY_MS;

  const byStart = new Map<number, SalesBucket>();
  for (let s = bucketOf(first); s <= end; s += step) {
    byStart.set(s, { key: dayKey(s), startMs: s, amount: 0, tickets: 0 });
  }
  for (const t of sold) {
    const b = byStart.get(bucketOf(ms(t.purchasedAt)!));
    if (!b) continue;
    b.amount += (Number(t.amount) || 0) / 100;
    b.tickets += Number(t.quantity) || 0;
  }
  const buckets = [...byStart.values()];
  return {
    unit,
    buckets,
    totalAmount: buckets.reduce((s, b) => s + b.amount, 0),
    totalTickets: buckets.reduce((s, b) => s + b.tickets, 0),
  };
}

/**
 * Tickets sold per ticket type, in the event's own order, with each type's cap.
 * Types that were sold but are no longer on the event are added at the end.
 */
export function salesByTier(event: Pick<DanEvent, "id" | "ticketTypes" | "totalTickets">, tickets: DanTicket[]): TierSales[] {
  const rows = new Map<string, TierSales>();
  for (const tt of event.ticketTypes ?? []) {
    rows.set(tt.name, { name: tt.name, sold: 0, limit: tt.limit && tt.limit > 0 ? tt.limit : null, amount: 0 });
  }
  for (const t of soldTickets(tickets, event.id ?? "")) {
    const name = t.ticketType || "Ticket";
    const row = rows.get(name) ?? { name, sold: 0, limit: null, amount: 0 };
    row.sold += Number(t.quantity) || 0;
    row.amount += (Number(t.amount) || 0) / 100;
    rows.set(name, row);
  }
  // An event without ticket types has one price — its cap is the event's total.
  if (rows.size === 1 && !(event.ticketTypes?.length) && event.totalTickets > 0) {
    const only = [...rows.values()][0];
    only.limit = event.totalTickets;
  }
  return [...rows.values()];
}

/** Round `max` up to a clean axis top and split it into `count` equal steps. */
export function niceTicks(max: number, count = 4): number[] {
  if (!(max > 0)) return [0, 1];
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  const top = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let v = 0; v <= top + step / 2; v += step) ticks.push(Math.round(v * 100) / 100);
  return ticks;
}
