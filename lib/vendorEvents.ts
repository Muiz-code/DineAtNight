/**
 * Matching vendors' event names to the real events (Admin → Vendors →
 * "Fix event names").
 *
 * A vendor stores the event it applied for as a title string. Titles typed by
 * hand (the apply form had a free-text box when no event was open) or left
 * behind by a renamed event don't match any real event, so exports showed
 * many "events". These pure helpers group the unmatched names, suggest the
 * real event for each, and work out each vendor's corrected list. The admin
 * reviews the suggestions before anything is saved.
 */
import type { DanVendor } from "@/lib/firestore";
import { NO_EVENT, eventKey } from "@/lib/vendorExport";

export type RealEvent = { title: string; dateMs: number };

/** Choice for a group: a real event title, "byDate", "remove" or "keep". */
export type EventFixChoice =
  | { kind: "event"; title: string }
  | { kind: "byDate" }
  | { kind: "remove" }
  | { kind: "keep" };

export type EventFixGroup = {
  /** eventKey of the typed name, or NO_EVENT for vendors with no event */
  key: string;
  /** How it was typed (most common first); empty for NO_EVENT */
  spellings: string[];
  vendors: DanVendor[];
  suggested: EventFixChoice;
};

const ms = (t?: { seconds: number } | null) => (t?.seconds ?? 0) * 1000;

/** "Edition 2", "2nd edition", "Dine at Night 3" → 2 / 3. Years (2026) are ignored. */
export function editionNumber(title: string): number | null {
  const nums = [...title.matchAll(/(?<!\d)(\d{1,2})(?:st|nd|rd|th)?(?!\d)/gi)].map((m) => Number(m[1]));
  const unique = [...new Set(nums)];
  return unique.length === 1 ? unique[0] : null;
}

/** The event a vendor most likely applied for: the first one on/after they registered, else the latest. */
export function eventByRegistration(v: DanVendor, events: RealEvent[]): string | null {
  if (!events.length) return null;
  const sorted = [...events].sort((a, b) => a.dateMs - b.dateMs);
  const t = ms(v.submittedAt);
  return (sorted.find((e) => e.dateMs >= t) ?? sorted[sorted.length - 1]).title;
}

function suggest(spellings: string[], vendors: DanVendor[], events: RealEvent[]): EventFixChoice {
  if (!events.length) return { kind: "keep" };
  // A number in the typed name ("Dine at Night 2", "2nd Edition") that only one real event shares
  const n = spellings.length ? editionNumber(spellings[0]) : null;
  if (n !== null) {
    const hits = events.filter((e) => editionNumber(e.title) === n);
    if (hits.length === 1) return { kind: "event", title: hits[0].title };
  }
  // Otherwise by when they registered; one event for all of them if they agree
  const picks = new Set(vendors.map((v) => eventByRegistration(v, events)));
  return picks.size === 1 ? { kind: "event", title: [...picks][0]! } : { kind: "byDate" };
}

/** Vendors whose event names don't match a real event, grouped by name. */
export function eventFixGroups(vendors: DanVendor[], events: RealEvent[]): EventFixGroup[] {
  const real = new Set(events.map((e) => eventKey(e.title)));
  const groups = new Map<string, { spellings: Map<string, number>; vendors: DanVendor[] }>();
  const add = (key: string, v: DanVendor, spelling?: string) => {
    const g = groups.get(key) ?? { spellings: new Map<string, number>(), vendors: [] as DanVendor[] };
    if (!g.vendors.includes(v)) g.vendors.push(v);
    if (spelling) g.spellings.set(spelling, (g.spellings.get(spelling) ?? 0) + 1);
    groups.set(key, g);
  };
  for (const v of vendors) {
    const names = (v.events ?? []).map((e) => e.trim()).filter((e) => eventKey(e));
    if (!names.length) add(NO_EVENT, v);
    for (const name of names) {
      const k = eventKey(name);
      if (!real.has(k)) add(k, v, name);
    }
  }
  return [...groups.entries()]
    .map(([key, g]) => {
      const spellings = [...g.spellings.entries()].sort((a, b) => b[1] - a[1]).map(([s]) => s);
      return { key, spellings, vendors: g.vendors, suggested: suggest(spellings, g.vendors, events) };
    })
    .sort((a, b) => (a.key === NO_EVENT ? 1 : b.key === NO_EVENT ? -1 : b.vendors.length - a.vendors.length));
}

/**
 * A vendor's event list after applying the choices (keyed by group key).
 * Returns null when nothing changes.
 */
export function fixedVendorEvents(
  v: DanVendor,
  choices: Record<string, EventFixChoice | undefined>,
  events: RealEvent[],
): string[] | null {
  const resolve = (c: EventFixChoice | undefined): string | null | undefined => {
    if (!c || c.kind === "keep") return undefined;
    if (c.kind === "remove") return null;
    if (c.kind === "byDate") return eventByRegistration(v, events) ?? undefined;
    return c.title;
  };
  const before = (v.events ?? []).map((e) => e.trim()).filter((e) => eventKey(e));
  let after: string[];
  if (!before.length) {
    const t = resolve(choices[NO_EVENT]);
    if (!t) return null;
    after = [t];
  } else {
    after = [];
    for (const name of before) {
      const t = resolve(choices[eventKey(name)]);
      if (t === null) continue; // removed
      after.push(t === undefined ? name : t);
    }
  }
  // One entry per event
  const seen = new Set<string>();
  after = after.filter((e) => (seen.has(eventKey(e)) ? false : (seen.add(eventKey(e)), true)));
  const same = after.length === (v.events ?? []).length && after.every((e, i) => e === v.events![i]);
  return same ? null : after;
}

/** For a preview: how many vendors in a group end up at each event. */
export function fixOutcome(
  group: EventFixGroup,
  choice: EventFixChoice,
  events: RealEvent[],
): { label: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const v of group.vendors) {
    let label: string;
    if (choice.kind === "keep") label = "Unchanged";
    else if (choice.kind === "remove") label = "No event";
    else if (choice.kind === "byDate") label = eventByRegistration(v, events) ?? "Unchanged";
    else label = choice.title;
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts.entries()].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count);
}

/**
 * A vendor who applied before: they re-applied (the apply form merges into
 * their old record) or they're also tagged with another event.
 */
export function isReturningVendor(v: DanVendor, forEventKey: string): boolean {
  if ((v.reapplyCount ?? 0) > 0) return true;
  return (v.events ?? []).some((e) => {
    const k = eventKey(e);
    return k !== "" && k !== forEventKey;
  });
}

export type EventVendorSummary = {
  total: number;
  approved: number;
  approvedNew: number;
  approvedReturning: number;
  pending: number;
  pendingReturning: number;
  declined: number;
};

/** Counts for one event (Admin → Vendors, when an event is picked). */
export function eventVendorSummary(vendors: DanVendor[], forEventKey: string): EventVendorSummary {
  const s: EventVendorSummary = { total: 0, approved: 0, approvedNew: 0, approvedReturning: 0, pending: 0, pendingReturning: 0, declined: 0 };
  for (const v of vendors) {
    const keys = (v.events ?? []).map(eventKey).filter(Boolean);
    const inEvent = forEventKey === NO_EVENT ? keys.length === 0 : keys.includes(forEventKey);
    if (!inEvent) continue;
    s.total++;
    const returning = isReturningVendor(v, forEventKey);
    if (v.status === "approved") {
      s.approved++;
      if (returning) s.approvedReturning++;
      else s.approvedNew++;
    } else if (v.status === "pending") {
      s.pending++;
      if (returning) s.pendingReturning++;
    } else {
      s.declined++;
    }
  }
  return s;
}
