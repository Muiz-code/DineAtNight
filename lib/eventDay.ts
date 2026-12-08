/**
 * When an event is on and when it's over (Lagos time). Events have a start
 * time but no end time, so an event counts as running from its start until
 * 06:00 Lagos the morning after its date.
 *
 *  - The public site shows "Happening now" on the event while it's running.
 *  - The daily job (/api/cron/events) marks it past and ended once it's over.
 */
const LAGOS_OFFSET_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** The morning after, in Lagos hours. */
export const EVENT_OVER_HOUR = 6;

/** 06:00 Lagos on the day after the event's date. */
export function eventOverAt(eventDateMs: number): number {
  const lagosMidnight = Math.floor((eventDateMs + LAGOS_OFFSET_MS) / DAY_MS) * DAY_MS - LAGOS_OFFSET_MS;
  return lagosMidnight + DAY_MS + EVENT_OVER_HOUR * 60 * 60 * 1000;
}

export type EventPhase = "upcoming" | "live" | "over";

export function eventPhase(eventDateMs: number | null | undefined, nowMs = Date.now()): EventPhase {
  if (eventDateMs == null || !Number.isFinite(eventDateMs)) return "upcoming";
  if (nowMs < eventDateMs) return "upcoming";
  return nowMs < eventOverAt(eventDateMs) ? "live" : "over";
}
